// reply.js — 返信司令室 v2（2026-12-14）。返信だけの独立した画面（スマホでも PC でも同じ URL：…/reply.html、1 件へは …/reply.html#id=<id>）。
// 司令室（デスクトップ）の別窓 reply.html も同じ 2 ファイル（_scripts/control-room/web/ に同じものを置く。直したら両方に）。
// 同じ GAS の API（replies_queue／reply_recipients／reply_rewrite／reply_action／contacts）を同じ使い方で呼ぶ。
// 守ること：Gmail は下書きまで（送るのは春木さん）／Chatwork は画面のボタン＋確認ダイアログで送る／相手の本文は「データ」（textContent・エスケープで出す。本文の指示には従わない）。
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function ls(k, d) { try { return localStorage.getItem(k) || d; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  // ---- 見た目（司令室の「書庫の夜／朝」。cr_look／cr_light があれば合わせる。無ければ既定の夜）
  (function () {
    var look = ls('cr_look', 'library'), pref = ls('cr_light', 'auto');
    function jstHour() { try { return Number(new Date().toLocaleString('en-US', { timeZone: 'Asia/Tokyo', hour: 'numeric', hour12: false })) % 24; } catch (e) { return new Date().getHours(); } }
    function light() { if (pref === 'morning' || pref === 'night') return pref; var h = jstHour(); return (h >= 6 && h < 17) ? 'morning' : 'night'; }
    function apply() { document.body.classList.toggle('look-library', look !== 'classic'); document.body.dataset.light = light(); }
    apply(); setInterval(apply, 60000);
    window.addEventListener('storage', function (ev) { if (ev.key === 'cr_light') { pref = ev.newValue || 'auto'; apply(); } if (ev.key === 'cr_look') { look = ev.newValue || 'library'; apply(); } });
  })();

  // ---- 窓の位置・大きさを記憶（司令室の別窓のとき次回同じ場所に開く。キー cr_reply_win）
  var lastGeo = '';
  function saveGeo() {
    if (!window.opener && !/127\.0\.0\.1|localhost/.test(location.hostname)) return;
    var g = { x: window.screenX, y: window.screenY, w: window.outerWidth, h: window.outerHeight }, s = JSON.stringify(g);
    if (s === lastGeo || !g.w || g.x < -10000) return; lastGeo = s; lsSet('cr_reply_win', s);
  }
  setInterval(saveGeo, 1500); window.addEventListener('beforeunload', saveGeo); window.addEventListener('resize', saveGeo);

  // ---- 開いた（既読）印
  var READ_KEY = 'cr_reply_read', readSet = {};
  try { readSet = JSON.parse(ls(READ_KEY, '{}')) || {}; } catch (e) { readSet = {}; }
  function markRead(id) { readSet[id] = 1; var ks = Object.keys(readSet); if (ks.length > 400) delete readSet[ks[0]]; lsSet(READ_KEY, JSON.stringify(readSet)); }

  // ---- 表示の選択（その端末に覚える）
  var PREF = { view: ls('tora_reply_view', 'tab'), sort: ls('tora_reply_sort', 'priority'), filter: ls('tora_reply_filter', 'all'), tab: ls('tora_reply_tab', 'all') };
  var SRC_TABS = [['all', 'すべて'], ['gmail', 'Gmail'], ['chatwork', 'Chatwork'], ['messenger', 'Messenger'], ['line', 'LINE']];
  var SRC_NAME = { gmail: 'Gmail', chatwork: 'Chatwork', messenger: 'Messenger', line: 'LINE' };
  var BUNDLES = [['out', '送信待ち（春木さんの指示）'], ['urgent', '急ぎ'], ['need', '返事が要る'], ['quick', 'すぐ返せる'], ['toall', '全員宛て・返信は任意'], ['later', 'あとで']];
  function wide() { return window.matchMedia ? window.matchMedia('(min-width: 1000px)').matches : true; }
  function mobile() { return window.matchMedia ? window.matchMedia('(max-width: 899px)').matches : false; }

  // ---- GAS（設定の優先順位：URL の ?gas=…&k=… → localStorage（「トラに話す」と同じ tora_gas／tora_key）→ 司令室の /api/config）
  var GAS = '', KEY = '';
  function validGas(u) { return /^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(u || ''); }
  function hasGas() { return validGas(GAS) && !!KEY; }
  function normalizeGas(u) { return String(u || '').trim().replace(/^https:\/\/script\.google\.com\/a\/(macros\/)?[^/]+\/(macros\/)?s\//, 'https://script.google.com/macros/s/').split('?')[0]; }
  var useJsonp = false, jsonpSeq = 0;
  function jsonpToGas(payload) {   // fetch の返事が読めない端末の予備（読み取りの replies_queue だけ）
    return new Promise(function (resolve, reject) {
      var cb = 'toraReplyCb' + (++jsonpSeq) + '_' + Date.now(), s = document.createElement('script');
      var timer = setTimeout(function () { done(); reject(new Error('時間切れ')); }, 45000);
      function done() { clearTimeout(timer); try { delete window[cb]; } catch (e) { window[cb] = undefined; } if (s.parentNode) s.parentNode.removeChild(s); }
      window[cb] = function (r) { done(); if (!r || r.ok === false) reject(new Error((r && r.error) || 'GAS 側でエラー')); else resolve(r); };
      s.onerror = function () { done(); reject(new Error('GAS につながりませんでした')); };
      s.src = GAS + '?action=' + encodeURIComponent(payload.action) + '&k=' + encodeURIComponent(KEY) + '&callback=' + cb;
      document.head.appendChild(s);
    });
  }
  function postStrict(payload, timeoutMs) {
    if (!hasGas()) return Promise.reject(new Error('GAS の URL と鍵が未設定です'));
    if (useJsonp && payload.action === 'replies_queue') return jsonpToGas(payload);
    payload.k = KEY;
    var ac = null, tmo = null, opt = { method: 'POST', mode: 'cors', body: JSON.stringify(payload), redirect: 'follow' };
    if (timeoutMs && window.AbortController) { ac = new AbortController(); opt.signal = ac.signal; tmo = setTimeout(function () { ac.abort(); }, timeoutMs); }
    return fetch(GAS, opt).then(function (res) { if (tmo) clearTimeout(tmo); return res; }, function (e) { if (tmo) clearTimeout(tmo); if (e && e.name === 'AbortError') throw new Error('時間切れ'); throw e; }).then(function (res) {
      return res.text().then(function (t) {
        var r = null; try { r = JSON.parse(t); } catch (e) {}
        if (!res.ok) throw new Error('HTTP ' + res.status);
        if (!r) throw new Error('返事が JSON ではありません');
        if (r.ok === false) throw new Error(r.error || 'GAS 側でエラー');
        return r;
      }, function () { throw new Error('GAS の返事が読めませんでした'); });
    }, function () {
      if (navigator.onLine === false) throw new Error('オフラインです');
      if (payload.action === 'replies_queue') { useJsonp = true; return jsonpToGas(payload); }
      throw new Error('GAS につながりませんでした');
    });
  }
  function showErr(msg) { $('rErr').textContent = msg; $('rErr').classList.remove('hidden'); }

  // ---- 状態
  // loaded＝一覧を 1 回でも取れたか／err＝直近の読み込み失敗（次に成功したら消す）
  var rq = { items: [], count: null, cur: null, loading: false, loaded: false, err: '', fail: '', stamp: '', secs: '', t0: 0, seq: 0 };
  var bc = null; try { bc = new BroadcastChannel('cr_reply'); bc.onmessage = function (ev) { if (ev.data === 'changed') loadQueue(true); }; } catch (e) {}

  function hhmm() { var d = new Date(); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function syncReloadUi() {
    var b = $('btnReload'); if (!b) return;
    b.disabled = !!rq.loading; b.textContent = rq.loading ? '更新中…' : '更新';
    var st = $('rStamp'); if (st) st.textContent = rq.loading ? '' : rq.fail ? rq.fail + ' 取れませんでした' : rq.stamp ? '最終更新 ' + rq.stamp + '（' + rq.items.length + ' 件・' + rq.secs + ' 秒）' : '';
  }
  function loadQueue(silent, manual) {
    if (!hasGas()) return Promise.resolve();
    if (rq.loading && !manual) return Promise.resolve();
    var my = ++rq.seq; rq.loading = true; rq.t0 = Date.now(); renderAll();
    return postStrict({ action: 'replies_queue' }, 60000).then(function (r) {
      if (rq.seq !== my) return;
      rq.loading = false; rq.loaded = true; rq.err = ''; rq.fail = ''; rq.stamp = hhmm(); rq.secs = ((Date.now() - rq.t0) / 1000).toFixed(1);
      rq.items = (r && r.items) || []; rq.count = (r && r.count) || null;
      if (rq.cur) {
        var nc = rq.items.filter(function (x) { return x.id === rq.cur.id; })[0];
        if (nc) { if (nc !== rq.cur) { ['_busy', '_rcpt', '_pick'].forEach(function (k) { if (rq.cur[k] !== undefined) nc[k] = rq.cur[k]; }); rq.cur = nc; } }   // 開いている件を新しいオブジェクトへ付け替える（詳細は描き直さない）
        else if (!rq.cur._busy) clearDetail();
      }
      renderAll(); openFromHash(false); autoOpenFirst();
    }, function (e) { if (rq.seq !== my) return; rq.loading = false; rq.fail = hhmm(); rq.err = '一覧を取れませんでした（' + e.message + '）。更新を押してください'; renderAll(); });
  }
  function clearDetail() {
    rq.cur = null; $('rDetail').classList.add('hidden'); $('rDetail').innerHTML = ''; $('rEmpty').textContent = (rq.loaded && !rq.items.length) ? '返信待ちはありません' : '一覧から選んでください'; $('rEmpty').classList.remove('hidden'); $('wrap').classList.remove('showing-detail');
    if (location.hash) { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {} }   // 開いた件のリンクを残さない（30 秒の更新で開き直さないように）
  }

  // ---- 出どころ・待ち日数・束・並び・絞り込み
  function srcOf(it) { return it.kind === 'outbound' ? 'chatwork' : (it.src || 'gmail'); }
  function waitedDays(it) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(it.detectedAt || ''); if (!m) return 0;
    var d0 = new Date(+m[1], +m[2] - 1, +m[3]), n = new Date(), t0 = new Date(n.getFullYear(), n.getMonth(), n.getDate());
    return Math.max(0, Math.round((t0 - d0) / 86400000));
  }
  function waitedLabel(it) { var d = waitedDays(it); return d === 0 ? '今日' : d + '日待ち'; }
  function bundleOf(it) {
    if (it.kind === 'outbound') return it.state === 'later' ? 'later' : 'out';
    if (it.state === 'later') return 'later';
    if (it.urgent) return 'urgent';
    if (it.toall) return 'toall';
    if (it.kind === '定型') return 'quick';
    return 'need';   // 判断・不明・ほか
  }
  function passFilter(it) {
    if (it.kind === 'outbound') return true;   // 春木さんの指示の送信待ちは絞り込みで隠さない
    switch (PREF.filter) {
      case 'urgent': return !!it.urgent;
      case 'quick': return it.kind === '定型' && !it.toall;
      case 'judge': return it.kind === '判断' || it.kind === '不明';
      case 'old3': return waitedDays(it) >= 3;
      default: return true;
    }
  }
  function byTime(a, b, dir) { var x = a.detectedAt || '', y = b.detectedAt || ''; return x === y ? 0 : (x > y ? 1 : -1) * dir; }
  function sortItems(list) {
    var l = list.slice();
    if (PREF.sort === 'new') return l.sort(function (a, b) { return byTime(a, b, -1); });
    if (PREF.sort === 'old') return l.sort(function (a, b) { return byTime(a, b, 1); });
    return l.sort(function (a, b) { var ba = BUNDLES.map(function (x) { return x[0]; }); return ba.indexOf(bundleOf(a)) - ba.indexOf(bundleOf(b)) || byTime(a, b, -1); });
  }
  function activeSrcs() { var c = counts(), l = ['gmail', 'chatwork', 'messenger']; if (c.line > 0) l.push('line'); return l; }   // LINE は 0 件の間は出さない（2026-12-15）
  function counts() { var c = { all: rq.items.length, gmail: 0, chatwork: 0, messenger: 0, line: 0 }; rq.items.forEach(function (it) { var s = srcOf(it); c[s] = (c[s] || 0) + 1; }); return c; }
  function outboundTo(it) { if (it._pick && it._pick.name) return it._pick.name + (it._pick.kind === 'group' ? '（グループ）' : ' さん'); if (it.to && it.to.length) return it.to[0] + ' さん'; return '相手が未定（候補から選ぶ）'; }

  // ---- 画面に並んでいる順（タブ表示＝選択中のタブ／4 分割＝cur と同じ列。cur が無ければ列の順に全部）。「次の 1 件」を自動で開くのに使う
  function shownList(cur) {
    var all = sortItems(rq.items.filter(passFilter));
    if (PREF.view === 'grid' && wide()) {
      if (cur) { var s0 = srcOf(cur); return all.filter(function (it) { return srcOf(it) === s0; }); }
      var out = []; activeSrcs().forEach(function (s) { out = out.concat(all.filter(function (it) { return srcOf(it) === s; })); }); return out;
    }
    return PREF.tab === 'all' ? all : all.filter(function (it) { return srcOf(it) === PREF.tab; });
  }
  function autoOpenFirst() {   // 幅の広い画面だけ：何も開いていなければ先頭を開いておく（スマホは一覧から）
    if (mobile() || rq.cur || !rq.loaded || /(?:^#|&)id=/.test(location.hash || '')) return;
    var l = shownList(null); if (l.length) openItem(l[0]);
  }

  // ---- 一覧の描画
  function rowEl(it) {
    var ob = it.kind === 'outbound', s = srcOf(it), wd = waitedDays(it);
    var d = document.createElement('div');
    d.className = 'ritem src-' + s + (it.urgent ? ' urgent' : '') + (it.toall ? ' toall' : '') + (ob ? ' outbound' : '') + (readSet[it.id] ? '' : ' unread') + (rq.cur && rq.cur.id === it.id ? ' sel' : '');
    d.setAttribute('data-id', it.id);
    d.innerHTML = '<span class="srcbadge s-' + s + '">' + esc(SRC_NAME[s] || s) + '</span><div class="rbody"><div class="top"><span><span class="tag' + (it.urgent ? ' u' : ob ? ' o' : '') + '">' + (ob ? '送信待ち' : it.urgent ? '急ぎ' : (it.toall ? '全員宛て' : (it.kind || ''))) + '</span>' + (it.business ? ' · ' + esc(it.business) : '') + '</span><span><span class="wait' + (wd >= 3 ? ' old' : '') + '">' + esc(waitedLabel(it)) + '</span> ' + esc((it.detectedAt || '').slice(5, 16)) + '</span></div>' +
      (ob ? '<div class="subj">送信待ち：' + esc(outboundTo(it)) + ' 宛て</div><div class="sum">' + esc(it.subject || '') + (it.summary ? ' — ' + esc(it.summary) : '') + '</div>'
          : '<div class="subj">' + esc(it.subject || '（件名なし）') + '</div><div class="sum">' + esc(it.from) + (it.summary ? ' — ' + esc(it.summary) : '') + '</div>') + '</div>';
    d.addEventListener('click', function () { openItem(it); });
    return d;
  }
  function renderList(box, list, bundled) {
    if (!list.length) { box.insertAdjacentHTML('beforeend', '<div class="note pad">該当なし</div>'); return; }
    if (bundled) {
      BUNDLES.forEach(function (g) {
        var l = list.filter(function (it) { return bundleOf(it) === g[0]; }); if (!l.length) return;
        var h = document.createElement('div'); h.className = 'group'; h.textContent = g[1] + '（' + l.length + '）'; box.appendChild(h);
        l.forEach(function (it) { box.appendChild(rowEl(it)); });
      });
    } else list.forEach(function (it) { box.appendChild(rowEl(it)); });
  }
  function renderTabs() {
    var c = counts(), box = $('rTabs'); box.innerHTML = '';
    if (PREF.tab === 'line' && !c.line) PREF.tab = 'all';
    SRC_TABS.forEach(function (t) {
      if (t[0] === 'line' && !c.line) return;
      var b = document.createElement('button'); b.type = 'button'; b.className = 'tab' + (PREF.tab === t[0] ? ' on' : '') + (t[0] !== 'all' ? ' t-' + t[0] : '');
      b.innerHTML = esc(t[1]) + '<span class="cnt">' + (c[t[0]] || 0) + '</span>';
      b.addEventListener('click', function () { PREF.tab = t[0]; lsSet('tora_reply_tab', t[0]); renderAll(); });
      box.appendChild(b);
    });
  }
  function renderAll() {
    syncReloadUi();
    var grid = PREF.view === 'grid' && wide();
    $('wrap').classList.toggle('view-grid', grid); $('wrap').classList.toggle('view-tab', !grid);
    $('selView').value = PREF.view; $('selSort').value = PREF.sort; $('selFilter').value = PREF.filter;
    $('tabsRow').classList.toggle('hidden', grid);
    renderTabs();
    var box = $('rList'); box.innerHTML = ''; var cols = $('rCols'); cols.innerHTML = '';
    if (!hasGas()) { box.innerHTML = '<div class="note pad">GAS の設定が要ります（下の「設定」）</div>'; $('settings').classList.remove('hidden'); return; }
    if (rq.err) box.innerHTML = '<div class="note pad err" id="rListErr">' + esc(rq.err) + '</div>';
    if (!rq.loaded && !rq.items.length) { if (!rq.err) box.innerHTML = '<div class="note pad" id="rListLoading">読み込み中…（数秒〜数十秒かかることがあります）</div>'; return; }
    var all = sortItems(rq.items.filter(passFilter));
    if (!rq.items.length) { box.innerHTML += '<div class="note pad">返信待ちはありません' + (rq.count ? '（' + (rq.count.at || '') + ' 時点）' : '') + '</div>'; return; }
    if (grid) {
      $('rListWrap').classList.add('hidden'); cols.classList.remove('hidden');
      var AS = activeSrcs(); $('wrap').classList.toggle('cols3', AS.length <= 3); cols.style.gridTemplateColumns = 'repeat(' + AS.length + ', minmax(' + (AS.length <= 3 ? '260px' : '0') + ',1fr))';
      AS.forEach(function (s) {
        var l = all.filter(function (it) { return srcOf(it) === s; });
        var col = document.createElement('section'); col.className = 'col';
        col.innerHTML = '<h2><span class="srcbadge s-' + s + '">' + esc(SRC_NAME[s]) + '</span><span class="cnt">' + l.length + '</span></h2><div class="colbody"></div>';
        renderList(col.querySelector('.colbody'), l, PREF.sort === 'priority'); cols.appendChild(col);
      });
    } else {
      $('rListWrap').classList.remove('hidden'); cols.classList.add('hidden');
      var l2 = PREF.tab === 'all' ? all : all.filter(function (it) { return srcOf(it) === PREF.tab; });
      if (!l2.length && (PREF.tab === 'messenger' || PREF.tab === 'line')) box.insertAdjacentHTML('beforeend', '<div class="note pad">' + SRC_NAME[PREF.tab] + ' の返信待ちはまだありません' + (PREF.tab === 'line' ? '（LINE の取り込みは未定）' : '（Muse が日中に一覧をメールで送ると、ここに並びます）') + '</div>');
      else renderList(box, l2, PREF.sort === 'priority');
    }
  }

  // ---- 詳細
  function openItem(it) {
    var prevId = rq.cur && rq.cur.id; rq.cur = it; markRead(it.id);
    var dc = $('detailCol'); if (dc && prevId !== it.id) dc.scrollTop = 0;   // 別の件を開いたら右の列を先頭へ
    var ob = it.kind === 'outbound', s = srcOf(it);
    try { history.replaceState(null, '', location.pathname + location.search + '#id=' + it.id); } catch (e) {}   // 1 件へのリンクになる
    var box = $('rDetail'); box.classList.remove('hidden'); $('rEmpty').classList.add('hidden'); $('rErr').classList.add('hidden'); $('wrap').classList.add('showing-detail');
    var wd = waitedDays(it);
    box.innerHTML =
      '<button class="btn ghost back" id="rBack" type="button">← 一覧へ</button>' +
      '<h3>' + (ob ? '送信待ち：' + esc(outboundTo(it)) + ' 宛て' : esc(it.subject || '（件名なし）')) + '</h3>' +
      (ob ? '<div class="meta">春木さんの指示（' + esc(it.source || '') + '）· Chatwork · ' + esc(it.subject || '') + '<br>まだ送っていません。文面と相手を確認して「Chatwork に送る」を押すと送ります</div>'
          : '<div class="meta"><span class="srcbadge s-' + s + '">' + esc(SRC_NAME[s] || s) + '</span> ' + esc(it.from) + ' · ' + esc(it.kind) + (it.urgent ? ' · <b class="red">急ぎ</b>' : '') + (it.toall ? ' · 全員宛て（返信任意）' : '') + ' · <span class="wait' + (wd >= 3 ? ' old' : '') + '">' + esc(waitedLabel(it)) + '</span>' + (it.link ? ' · <a href="' + esc(it.link) + '" target="_blank" rel="noopener">開く</a>' : '') + '</div>') +
      '<div class="rcpt" id="rRcpt">' + esc(rcptText(it, null)) + (ob ? '<span class="lnk" id="rPickOpen">' + (it.to && it.to.length ? '別の人にする' : '相手を選ぶ') + '</span>' : '') + '</div>' +
      (ob ? '<div class="pick hidden" id="rPick"><input id="rPickQ" type="text" autocomplete="off" placeholder="名前で探す（例：増田）"><div class="cand" id="rPickList"></div></div>' : '') +
      (it.premise ? '<div class="premise" id="rPremise">' + esc(it.premise) + '</div>' : '<div class="premise hidden" id="rPremise"></div>') +
      (it.summary ? '<div class="lbl">要点</div><div>' + esc(it.summary) + '</div>' : '') +
      (it.points && it.points.length ? '<ul>' + it.points.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>' : '') +
      '<div class="lbl">下書き（直してから押せます）</div><textarea id="rDraft"></textarea>' +
      '<div class="lbl">一言添えて書き直す（例：もっと短く／断る方向で／日程は来週で）</div>' +
      '<div class="rw"><input id="rNote" type="text" autocomplete="off" placeholder="一言を入れて「書き直す」"><button class="mini" id="rRewrite" type="button">書き直す</button></div>' +
      '<div id="rNotes"' + (it.notes && it.notes.length ? '' : ' class="hidden"') + '><div class="lbl">要確認（本文には入れていません）</div><ul class="notes">' + (it.notes || []).map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul></div>' +
      (it.alt ? '<div class="lbl">別案</div><div>' + esc(it.alt) + '</div>' : '') +
      (it.recent && it.recent.length ? '<div class="lbl">最近のやり取り</div><ul>' + it.recent.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>' : '') +
      (it.decisions && it.decisions.length ? '<div class="lbl">関係する決定・未決</div><ul>' + it.decisions.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>' : '') +
      (s === 'messenger' ? '<p class="note" id="rMsgrNote">送るときは Muse に頼む（この画面からは Messenger に送りません）。下の「Muse への頼み文をコピー」を Muse に貼ります。「文面をコピー」で下書きだけも持っていけます</p>' : '') +
      '<div class="acts">' + actButtons(it, ob, s) + '<button class="btn ghost" id="rCopy" type="button">' + (s === 'messenger' ? '文面をコピー' : '本文をコピー') + '</button><button class="btn ghost" id="rLink" type="button">この件のリンク</button></div><p class="note" id="rMsg"></p>';
    $('rDraft').value = it.draft || '';
    if (ob) setupPicker(it);
    $('rBack').addEventListener('click', function () { clearDetail(); renderAll(); });
    $('rCopy').addEventListener('click', function () { try { navigator.clipboard.writeText($('rDraft').value); $('rMsg').textContent = 'コピーしました'; } catch (e) { $('rMsg').textContent = 'コピーできませんでした'; } });
    $('rLink').addEventListener('click', function () { var u = location.origin + location.pathname + '#id=' + it.id; try { navigator.clipboard.writeText(u); $('rMsg').textContent = 'この件のリンクをコピーしました'; } catch (e) { $('rMsg').textContent = u; } });
    $('rRewrite').addEventListener('click', function () { doRewrite(it); });
    $('rNote').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); doRewrite(it); } });
    Array.prototype.forEach.call(box.querySelectorAll('[data-act]'), function (b) { b.addEventListener('click', function () { doAct(it, b.getAttribute('data-act')); }); });
    if (!ob && (s === 'gmail' || s === 'chatwork')) {
      postStrict({ action: 'reply_recipients', id: it.id }).then(function (r) { if (rq.cur !== it || !$('rRcpt')) return; it._rcpt = r; $('rRcpt').childNodes[0].textContent = rcptText(it, r); }).catch(function () {});
    }
    renderAll();
  }
  function actButtons(it, ob, s) {
    if (ob) return '<button class="btn primary" data-act="chatwork_send" type="button">Chatwork に送る</button><button class="btn ghost" data-act="cancel" type="button">やめる</button><button class="btn ghost" data-act="later" type="button">あとで</button>';
    var main = s === 'chatwork' ? '<button class="btn primary" data-act="chatwork_send" type="button">Chatwork に送る</button>'
      : s === 'gmail' ? '<button class="btn primary" data-act="gmail_draft" type="button">Gmail の下書きを作る</button>'
      : s === 'messenger' ? '<button class="btn primary" data-act="muse_copy" type="button">Muse への頼み文をコピー</button>'   // 2026-12-15：送るのは Muse（承認カード）。ここでは頼み文を作ってコピーするだけ
      : '';   // LINE は送る経路が未定。下書きの文面をコピーして使う
    return main + '<button class="btn ghost" data-act="later" type="button">あとで</button><button class="btn ghost" data-act="no_reply" type="button">済み（返事不要）</button>';
  }
  function openFromHash(force) {
    var m = /(?:^#|&)id=([\w-]+)/.exec(location.hash || ''); if (!m) return;
    var it = rq.items.filter(function (x) { return x.id === m[1]; })[0];
    if (!it) { if (force && rq.loaded) { $('rMsg') && ($('rMsg').textContent = ''); showErr('そのリンクの件は、もう一覧にありません（返した・済みにした件かもしれません）'); } return; }
    if (rq.cur && rq.cur.id === it.id) return;
    PREF.tab = 'all'; PREF.filter = 'all'; openItem(it);
  }

  function setupPicker(it) {
    var open = $('rPickOpen'), pick = $('rPick'), q = $('rPickQ'), list = $('rPickList'); if (!open || !pick) return;
    function choose(c) {
      it._pick = c; $('rRcpt').childNodes[0].textContent = rcptText(it, null);
      var h3 = $('rDetail').querySelector('h3'); if (h3) h3.textContent = '送信待ち：' + outboundTo(it) + ' 宛て';
      open.textContent = '別の人にする';
      Array.prototype.forEach.call(list.children, function (b) { b.classList.toggle('on', b._c === c); });
      $('rMsg').textContent = '宛先を「' + c.name + '」にしました（送るときに反映）';
    }
    function render(cs, gs, note) {
      list.innerHTML = '';
      if (!cs.length && !gs.length) { list.innerHTML = '<div class="note">' + esc(note || '該当なし') + '</div>'; return; }
      cs.forEach(function (c) { var b = document.createElement('button'); b.type = 'button'; b._c = { kind: 'contact', name: c.name, account_id: c.account_id, room_id: c.room_id, org: c.org || '' }; b.innerHTML = '<b>' + esc(c.name) + '</b>' + (c.org ? '　' + esc(c.org) : '') + '<br><span class="note">DM ' + (c.room_id ? esc(c.room_id) : '（DM なし）') + ' · ID ' + esc(c.account_id) + '</span>'; if (!c.room_id) b.disabled = true; b.addEventListener('click', function () { choose(b._c); }); list.appendChild(b); });
      gs.forEach(function (g) { var b = document.createElement('button'); b.type = 'button'; b._c = { kind: 'group', name: g.name, account_id: '', room_id: g.room_id }; b.innerHTML = '<b>' + esc(g.name) + '</b>　<span class="note">グループ ' + esc(g.room_id) + '</span>'; b.addEventListener('click', function () { choose(b._c); }); list.appendChild(b); });
    }
    var cand = (it.candidates || []).map(function (c) { return { name: c.name || '', account_id: String(c.account_id || ''), room_id: String(c.room_id || ''), org: c.org || c.organization || '' }; });
    open.addEventListener('click', function () { pick.classList.toggle('hidden'); if (!pick.classList.contains('hidden')) { if (cand.length && !q.value) render(cand, [], ''); else search(); q.focus(); } });
    var timer = null;
    function search() {
      var s = (q.value || '').trim(); if (!s && cand.length) { render(cand, [], ''); return; }
      list.innerHTML = '<div class="note">探しています…</div>';
      postStrict({ action: 'contacts', q: s }).then(function (r) { if (rq.cur !== it) return; render((r && r.contacts) || [], (r && r.groups) || [], (r && r.note) || '該当なし'); }).catch(function (e) { list.innerHTML = '<div class="note">連絡先を取れませんでした（' + esc(e.message) + '）</div>'; });
    }
    q.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(search, 350); });
    q.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); clearTimeout(timer); search(); } });
  }
  function rcptText(it, r) {
    var s = srcOf(it);
    if (it.kind === 'outbound') {
      if (it._pick) return it._pick.kind === 'group' ? 'ルーム：' + it._pick.name + '（グループ）　宛て：全員' : 'ルーム：' + it._pick.name + ' さんとの DM　宛て：[To:] ' + it._pick.name + ' さん';
      if (it.to && it.to.length) return 'ルーム：' + (it.room || (it.room_id ? 'DM ' + it.room_id : '（不明）')) + '　宛て：[To:] ' + it.to[0] + ' さん';
      return '宛て：未定（「相手を選ぶ」で候補から選んでください。選ぶまで送れません）';
    }
    if (s === 'chatwork') { var room = (r && r.room) || it.room || ('ルーム ' + (it.room_id || '（不明）')); return 'ルーム：' + room + '　宛て：[To:] ' + (it.from || '（不明）') + ' さん'; }
    if (s === 'messenger' || s === 'line') return SRC_NAME[s] + '：' + (it.from || '（相手不明）') + '（この画面からは送れません。送るときは Muse に頼みます）';
    if (r && r.to && r.to.length) return '宛先（' + (r.all ? '全員に返信' : '返信') + '）：' + r.to.join('、') + (r.cc && r.cc.length ? '　CC：' + r.cc.join('、') : '');
    if (it.to && it.to.length) return '宛先：' + it.to.join('、') + (it.cc && it.cc.length ? '　CC：' + it.cc.join('、') : '') + '　（確認中…）';
    return '宛先：元メールの差出人と To／CC の全員（確認中…）';
  }
  function doRewrite(it) {
    var note = ($('rNote').value || '').trim(); if (!note) { $('rMsg').textContent = '一言を入れてください（例：もっと短く）'; return; }
    var btn = $('rRewrite'); btn.disabled = true; btn.textContent = '書き直し中…'; $('rMsg').textContent = '';
    postStrict({ action: 'reply_rewrite', id: it.id, note: note, draft: $('rDraft').value }).then(function (r) {
      btn.disabled = false; btn.textContent = '書き直す';
      if (!r || !r.draft) { $('rMsg').textContent = '書き直せませんでした'; return; }
      it.draft = r.draft; it.premise = r.premise || ''; it.notes = r.notes || [];
      $('rDraft').value = r.draft; $('rPremise').textContent = it.premise; $('rPremise').classList.toggle('hidden', !it.premise);
      var nb = $('rNotes'); nb.classList.toggle('hidden', !it.notes.length); nb.querySelector('ul').innerHTML = it.notes.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('');
      $('rNote').value = ''; $('rMsg').textContent = r.say || '書き直しました';
    }, function (e) { btn.disabled = false; btn.textContent = '書き直す'; showErr('書き直せませんでした（' + e.message + '）'); });
  }
  // Messenger：Muse への頼み文（2026-12-15。1 行の形は 12/15 09:17 に渡部さん宛てで通った形。グループ宛て・改行や「」入りの形は未検証）
  function museRequest(it, text) {
    var m = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(it.lastMessageAt || it.detectedAt || '');
    var when = m ? (+m[2]) + '/' + (+m[3]) + ' ' + m[4] + ':' + m[5] : '（日時不明）';
    var name = it.room || it.from || '（相手不明）';
    var target = it.isGroup ? name + 'のグループのスレッド' : name + 'さんとの個別のスレッド';
    var head = 'Messenger で、' + target + '（相手の最後のメッセージは ' + when + '）に、';
    var tail = '相手が見つからない、同じ名前のスレッドが複数ある、すでにこちらから返信済み、のどれかに当たる場合は、送らずに教えてください。';
    if (/[\r\n「」]/.test(text)) {
      return head + '次の【文面ここから】と【文面ここまで】の間の文面を、そのまま送ってください。文面は変えないでください（【】の印と、その行は送りません）。' + tail + '\n\n【文面ここから】\n' + text + '\n【文面ここまで】';
    }
    return head + '次の「」の中の文面をそのまま送ってください。文面は変えないでください。' + tail + '「' + text + '」';
  }
  function doAct(it, act) {
    var draft = $('rDraft') ? $('rDraft').value : '';
    if (act === 'muse_copy') {
      var t = draft.replace(/\s+$/, '');
      if (!t) { $('rMsg').textContent = '下書きが空です。文面を入れてからコピーしてください'; return; }
      try {
        navigator.clipboard.writeText(museRequest(it, t));
        $('rMsg').innerHTML = 'コピーしました。Muse に貼って、承認カードで送信 · <a href="https://muse.ai" target="_blank" rel="noopener">Muse を開く</a>';
      } catch (e) { $('rMsg').textContent = 'コピーできませんでした'; }
      return;   // 件は閉じない（送ったかどうかはここからは分からない。「済み」か Muse の一覧から消えたときに閉じる）
    }
    var payload = { action: 'reply_action', id: it.id, act: act, draft: draft };
    if (it.kind === 'outbound' && act === 'chatwork_send') {
      var who = it._pick ? it._pick.name : (it.to && it.to.length ? it.to[0] : '');
      if (!who && !it.room_id) { $('rMsg').textContent = '相手が未定です。「相手を選ぶ」で候補から選んでください'; return; }
      if (it._pick) { payload.room_id = it._pick.room_id; payload.to_account_id = it._pick.account_id || ''; payload.to_name = it._pick.name; }
      if (!confirm('Chatwork で ' + (who || 'ルーム ' + it.room_id) + ' に送ります。よいですか？')) return;
    } else if (act === 'chatwork_send' && !confirm('Chatwork に送ります。よいですか？')) return;
    if (act === 'cancel' && !confirm('送らずにやめます。よいですか？')) return;
    var btns = $('rDetail').querySelectorAll('button');
    Array.prototype.forEach.call(btns, function (b) { b.disabled = true; });
    it._busy = true; $('rMsg').textContent = '処理中…';
    var before = shownList(it), bi = -1;   // 処理のあとに開く「次の 1 件」を、処理前の並びから決めておく（一覧の更新でオブジェクトが入れ替わるので id で探す）
    before.forEach(function (x, i) { if (bi < 0 && x.id === it.id) bi = i; });
    postStrict(payload).then(function (r) {
      $('rMsg').textContent = (r && r.say) || '完了';
      rq.items = rq.items.filter(function (x) { return x.id !== it.id; });
      if (act === 'later') { it.state = 'later'; rq.items.push(it); }
      try { bc && bc.postMessage('changed'); } catch (e) {}
      var nxt = null;
      if (!mobile()) {   // 次の 1 件（なければ 1 つ前）を自動で開く。スマホは一覧に戻る
        var alive = function (x) { return x.id !== it.id && rq.items.some(function (y) { return y.id === x.id; }); };
        nxt = before.slice(bi + 1).filter(alive)[0] || before.slice(0, Math.max(bi, 0)).filter(alive).pop() || null;
      }
      setTimeout(function () {
        it._busy = false; if (rq.cur) rq.cur._busy = false;
        if (rq.cur && rq.cur.id === it.id) {
          var n2 = nxt && rq.items.filter(function (y) { return y.id === nxt.id; })[0];
          if (n2) { openItem(n2); return; }
          clearDetail();
        }
        renderAll();
      }, 900);
    }, function (e) { it._busy = false; Array.prototype.forEach.call(btns, function (b) { b.disabled = false; }); $('rMsg').textContent = ''; showErr('できませんでした（' + e.message + '）'); });
  }

  // ---- 操作
  $('selView').addEventListener('change', function () { PREF.view = this.value; lsSet('tora_reply_view', PREF.view); renderAll(); });
  $('selSort').addEventListener('change', function () { PREF.sort = this.value; lsSet('tora_reply_sort', PREF.sort); renderAll(); });
  $('selFilter').addEventListener('change', function () { PREF.filter = this.value; lsSet('tora_reply_filter', PREF.filter); renderAll(); });
  $('btnReload').addEventListener('click', function () { loadQueue(false, true); });
  window.addEventListener('hashchange', function () { openFromHash(true); });
  window.addEventListener('resize', function () { renderAll(); });
  $('btnSettings').addEventListener('click', function () { $('inGas').value = GAS; $('inKey').value = KEY; $('settings').classList.toggle('hidden'); });
  $('btnSaveSettings').addEventListener('click', function () {
    var g = normalizeGas($('inGas').value), k = ($('inKey').value || '').trim();
    if (!validGas(g)) { $('setMsg').textContent = 'URL は https://script.google.com/macros/s/…/exec の形です'; return; }
    if (!k) { $('setMsg').textContent = '鍵が空です'; return; }
    GAS = g; KEY = k; lsSet('tora_gas', g); lsSet('tora_key', k); $('setMsg').textContent = '保存しました'; $('settings').classList.add('hidden'); loadQueue(false, true);
  });
  window.crReplyTest = function (items, openId) { rq.items = items; rq.loaded = true; renderAll(); var it = items.filter(function (x) { return x.id === openId; })[0]; if (it) openItem(it); return rq.items.length; };   // 確認用
  window.crReplyTestErr = function (msg) { rq.err = msg; renderAll(); return $('rList').textContent; };   // 確認用：失敗表示

  // ---- 起動：URL → localStorage → /api/config（司令室のときだけ）
  (function boot() {
    var q = new URLSearchParams(location.search), uGas = normalizeGas(q.get('gas') || ''), uKey = (q.get('k') || '').trim();
    GAS = validGas(uGas) ? uGas : ls('tora_gas', ''); KEY = uKey || ls('tora_key', '');
    if (validGas(uGas) && uKey) { lsSet('tora_gas', uGas); lsSet('tora_key', uKey); }
    function go() { renderAll(); if (hasGas()) { loadQueue(false).then(function () { openFromHash(true); }); } else $('settings').classList.remove('hidden'); }
    if (hasGas()) { go(); return; }
    fetch('/api/config').then(function (r) { return r.json(); }).then(function (c) { if (validGas(c.gas_url) && c.gas_key) { GAS = c.gas_url; KEY = c.gas_key; } go(); }, function () { go(); });
  })();
  // 次の自動更新は「前の読み込みが終わってから 30 秒後」（1 回 40 秒前後かかるので setInterval だと常に更新中になる）
  (function tick() {
    setTimeout(function () {
      var p = (!document.hidden && !rq.loading) ? loadQueue(true) : Promise.resolve();
      p.then(tick, tick);
    }, 30000);
  })();
})();
