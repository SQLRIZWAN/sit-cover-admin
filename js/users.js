(function () {
  'use strict';

  function el(id) { return document.getElementById(id); }

  var users = [];
  var query = '';
  var attached = false;
  var loaded = false;
  var loadError = '';

  function esc(v) { return App.esc(v); }

  function initial(u) {
    var s = (u.name || u.email || '?').trim();
    return (s.charAt(0) || '?').toUpperCase();
  }

  function photoOf(u) { return App.safeImgUrl(u && u.photo); }

  function avatarHTML(u) {
    var photo = photoOf(u);
    if (photo) {
      return '<img src="' + esc(photo) + '" alt="" referrerpolicy="no-referrer" data-fb="' + esc(initial(u)) + '">';
    }
    return '<span class="uc-ph">' + esc(initial(u)) + '</span>';
  }

  function matches(u) {
    if (!query) return true;
    var hay = ((u.name || '') + ' ' + (u.email || '') + ' ' + (u.phone || '') + ' ' + (u.info || '')).toLowerCase();
    return hay.indexOf(query) >= 0;
  }

  // Kuwait local numbers go through App.waLink so phones open the installed
  // WhatsApp app directly instead of the web "Open app" page.
  function waFor(phone) {
    // 00965… bhi sahi bane — common.js ka normalizer (App.waLink bhi wohi
    // use karta hai, do dafa lagna safe hai).
    var n = App.waNum ? App.waNum(phone) : String(phone || '').replace(/[^0-9]/g, '');
    if (!n) return null;
    return App.waLink ? App.waLink(n, '') : 'https://wa.me/' + n;
  }

  // WhatsApp is offered only when the customer has saved their own number —
  // never silently swapped for the shop's number.
  function shopWa() {
    return null;
  }

  function card(u) {
    var last = u.lastLoginAt ? App.fmtDate(u.lastLoginAt) : '—';
    var uid = esc(u.uid || u.email || u.name || '');

    return '<div class="ucard ucard-mini" data-uid="' + esc(u.uid || '') + '" data-email="' + esc(u.email || '') + '">' +
      '<div class="uc-av">' +
        (photoOf(u)
          ? '<button type="button" class="uc-dp" data-dp="' + esc(photoOf(u)) +
            '" data-dpname="' + esc(u.name || u.email || 'User') + '" title="View full photo">' +
            avatarHTML(u) + '</button>'
          : avatarHTML(u)) +
      '</div>' +
      '<div class="uc-main">' +
        '<div class="uc-top">' +
          '<b>' + esc(u.name || 'Unnamed user') + '</b>' +
          '<span class="badge google">Google</span>' +
        '</div>' +
        '<div class="uc-mail">' + esc(u.email || 'no email') + '</div>' +
        '<div class="uc-meta">📞 ' + esc(u.phone || 'no phone') +
          '<span class="dot">•</span>🔄 ' + esc(last) + '</div>' +
      '</div>' +
      '<div class="uc-r">' +
        '<button type="button" class="btn btn-pri btn-sm" data-detail="' + esc(uid) + '">View</button>' +
      '</div>' +
    '</div>';
  }

  function render() {
    var total = users.length;
    var withPhoto = users.filter(function (u) { return !!photoOf(u); }).length;
    var withPhone = users.filter(function (u) { return !!u.phone; }).length;
    var week = Date.now() - 7 * 864e5;
    var new7 = users.filter(function (u) { return (u.lastLoginAt || 0) >= week; }).length;

    if (el('uTotal')) el('uTotal').textContent = total;
    if (el('uWithPhoto')) el('uWithPhoto').textContent = withPhoto;
    if (el('uWithPhone')) el('uWithPhone').textContent = withPhone;
    if (el('uNew7')) el('uNew7').textContent = new7;

    var list = users.filter(matches).sort(function (a, b) {
      return (b.lastLoginAt || 0) - (a.lastLoginAt || 0);
    });

    if (el('uCount')) {
      el('uCount').textContent = !loaded && !loadError
        ? 'Loading users…'
        : (total
          ? total + ' registered user' + (total === 1 ? '' : 's')
          : 'no users yet');
    }
    if (el('uShown')) {
      el('uShown').textContent = query ? (list.length + ' of ' + total + ' match') : '';
    }

    var box = el('uList');
    if (!box) return;

    if (loadError) {
      box.innerHTML = '<div class="empty-box"><div class="big">🔒</div><b>Cannot read users</b>' +
        esc(loadError) +
        '<div style="margin-top:14px"><button class="btn btn-ghost" type="button" id="uRetry">Retry</button></div></div>';
      var rb = el('uRetry');
      if (rb) rb.addEventListener('click', function () { loadError = ''; loaded = false; attached = false; render(); attach(); });
      return;
    }

    if (!loaded) {
      box.innerHTML = '<div class="empty-box"><div class="big">👥</div><b>Loading users…</b>' +
        'Waiting for the shop database.</div>';
      return;
    }

    if (!total) {
      box.innerHTML = '<div class="empty-box"><div class="big">👥</div><b>No users yet</b>' +
        'Nobody has signed in with Google on the website so far. ' +
        'Sign-ins appear here instantly.</div>';
      return;
    }

    if (!list.length) {
      box.innerHTML = '<div class="empty-box"><div class="big">🔍</div><b>No matching users</b>' +
        'Nothing matches “' + esc(query) + '”.</div>';
      return;
    }

    box.innerHTML = '<div class="ulist">' + list.map(card).join('') + '</div>';

    // Full-size profile photo — tap the avatar or the "View DP" button.
    $$('.ucard').forEach(function (c) {
      $$('[data-dp]', c).forEach(function (b) {
        b.addEventListener('click', function (e) {
          e.stopPropagation();
          App.viewImage(b.getAttribute('data-dp'), b.getAttribute('data-dpname'));
        });
      });
      // "Full details" opens everything we know about this customer.
      $$('[data-detail]', c).forEach(function (b) {
        b.addEventListener('click', function (e) {
          e.stopPropagation();
          var key = b.getAttribute('data-detail');
          var u = null;
          for (var i = 0; i < users.length; i++) {
            var cand = users[i];
            if (esc(cand.uid || '') === key || esc(cand.email || '') === key || esc(cand.name || '') === key) { u = cand; break; }
          }
          if (u) showDetail(u);
        });
      });
    });
  }

  function showDetail(u) {
    var back = document.getElementById('uDetail');
    if (!back) {
      back = document.createElement('div');
      back.id = 'uDetail';
      back.className = 'udetail-back';
      document.body.appendChild(back);
    }
    var wa = waFor(u.phone) || shopWa();
    var joined = u.createdAt ? App.fmtDate(u.createdAt) : '—';
    var last = u.lastLoginAt ? App.fmtDate(u.lastLoginAt) : '—';
    var rows = [
      ['Full name', u.name || '—'],
      ['Email', u.email || '—'],
      ['Phone', u.phone || 'Not saved'],
      ['Delivery notes / info', u.info || '—'],
      ['Joined', joined],
      ['Last sign-in', last],
      ['Provider', u.provider || 'google'],
      ['User ID (uid)', u.uid || '—']
    ];
    var html = '<div class="udetail-card" role="dialog" aria-modal="true" aria-label="User details">' +
      '<div class="udetail-top">' +
        '<div class="uc-av uc-av-lg">' + avatarHTML(u) + '</div>' +
        '<div><b>' + esc(u.name || 'Unnamed user') + '</b><div class="uc-mail">' + esc(u.email || 'no email') + '</div></div>' +
        '<button type="button" class="udetail-x" id="uDetailX" aria-label="Close">✕</button>' +
      '</div>' +
      '<div class="udetail-rows">' +
        rows.map(function (r) {
          return '<div class="udetail-row"><span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>';
        }).join('') +
      '</div>' +
      '<div class="udetail-acts">' +
        (u.email ? '<a class="btn btn-ghost btn-sm" href="mailto:' + esc(u.email) + '">Email</a>' : '') +
        (u.phone ? '<a class="btn btn-ghost btn-sm" href="tel:' + esc(String(u.phone).replace(/[^\d+]/g, '')) + '">Call</a>' : '') +
        (wa ? '<a class="btn btn-ghost btn-sm" href="' + esc(wa) + '" target="_blank" rel="noopener">💬 WhatsApp</a>' : '') +
        (photoOf(u) ? '<button type="button" class="btn btn-ghost btn-sm" id="uDetailDp">View full photo</button>' : '') +
      '</div>' +
      '<div class="udetail-stats" id="uDetailStats"><div class="udetail-loading">Loading purchase history…</div></div>' +
    '</div>';
    back.innerHTML = html;
    back.hidden = false;
    back.style.display = '';
    var close = function () {
      back.hidden = true;
      back.style.display = 'none';
      back.innerHTML = '';
    };
    var x = document.getElementById('uDetailX');
    if (x) x.addEventListener('click', close);
    back.onclick = function (e) { if (e.target === back) close(); };
    document.addEventListener('keydown', function onEsc(e) {
      if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onEsc); }
    });
    var dp = document.getElementById('uDetailDp');
    if (dp) dp.addEventListener('click', function () { App.viewImage(photoOf(u), u.name || u.email || 'User'); });
    var f = document.getElementById('uDetailX');
    if (f) f.focus();

    loadUserStats(u);
  }

  // Pull this customer's all-time orders + saved basket so the detail view
  // shows what they actually bought, how much they spent, and what is sitting
  // in their cart right now.
  function loadUserStats(u) {
    var box = document.getElementById('uDetailStats');
    if (!box || !App.DB || !u.uid) {
      if (box) box.innerHTML = '<div class="udetail-loading">No purchase data available.</div>';
      return;
    }
    var ordersRef = App.DB.ref('orders').orderByChild('uid').equalTo(u.uid).limitToLast(500);
    Promise.all([
      ordersRef.once('value').catch(function () { return null; }),
      App.DB.ref('stats/carts/' + u.uid).once('value').catch(function () { return null; })
    ]).then(function (res) {
      var osnap = res[0], csnap = res[1];
      var orders = [];
      if (osnap) osnap.forEach(function (ch) { var v = ch.val() || {}; v.id = v.id || ch.key; orders.push(v); });
      orders.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });

      var spent = 0, delivered = 0, active = 0;
      var prodMap = {};
      orders.forEach(function (o) {
        var st = App.orderStatus(o);
        // Cancelled order ka paisa spent/products mein nahi gino.
        if (st !== 'cancelled') spent += Number(o.total) || 0;
        if (st === 'delivered') delivered++;
        else if (st !== 'cancelled') active++;
        if (st === 'cancelled') return;
        (o.items || []).forEach(function (it) {
          var key = String(it.productId || it.id || it.name || '');
          if (!key) return;
          if (!prodMap[key]) prodMap[key] = { name: it.name || key, qty: 0, spent: 0 };
          prodMap[key].qty += Number(it.qty) || 1;
          prodMap[key].spent += (Number(it.price) || 0) * (Number(it.qty) || 1);
        });
      });
      var prods = Object.keys(prodMap).map(function (k) { return prodMap[k]; })
        .sort(function (a, b) { return b.qty - a.qty; }).slice(0, 8);

      var basket = [];
      var cval = csnap && csnap.val();
      var raw = cval && cval.items;
      if (Array.isArray(raw)) basket = raw;
      else if (raw && typeof raw === 'object') basket = Object.keys(raw).sort().map(function (k) { return raw[k]; });
      basket = (basket || []).filter(Boolean);

      var html = '';
      html += '<div class="ustat-grid">' +
        '<div class="ustat"><b>' + orders.length + '</b><span>Orders</span></div>' +
        '<div class="ustat"><b>' + active + '</b><span>In progress</span></div>' +
        '<div class="ustat"><b>' + delivered + '</b><span>Delivered</span></div>' +
        '<div class="ustat"><b>' + App.fmtKD(spent) + '</b><span>Total spent</span></div>' +
      '</div>';

      html += '<div class="ustat-sec"><h4>Order history</h4>';
      if (!orders.length) html += '<div class="ustat-empty">No orders yet.</div>';
      else html += orders.slice(0, 12).map(function (o) {
        var st = App.orderStatus(o);
        var itemsN = (o.items || []).length;
        return '<a class="ustat-row ustat-order" href="orders.html?o=' + encodeURIComponent(o.id || '') + '">' +
          '<span>#' + esc(String(o.id || '').slice(-8).toUpperCase()) +
            ' <i class="ustat-st ' + App.esc(st) + '">' + esc(st) + '</i></span>' +
          '<b>' + App.fmtKD(o.total) + ' · ' + esc(App.fmtDate(o.createdAt)) + '</b></a>';
      }).join('');
      html += '</div>';

      html += '<div class="ustat-sec"><h4>Products bought (all time)</h4>';
      if (!prods.length) html += '<div class="ustat-empty">Nothing purchased yet.</div>';
      else html += prods.map(function (p) {
        return '<div class="ustat-row"><span>' + esc(p.name) + '</span>' +
          '<b>×' + p.qty + ' · ' + App.fmtKD(p.spent) + '</b></div>';
      }).join('');
      html += '</div>';

      html += '<div class="ustat-sec"><h4>Saved basket (in their cart now)</h4>';
      if (!basket.length) html += '<div class="ustat-empty">Basket is empty.</div>';
      else html += basket.map(function (it) {
        return '<div class="ustat-row"><span>' + esc(it.name || it.productId || it.id || 'Item') + '</span>' +
          '<b>×' + (Number(it.qty) || 1) + ' · ' + App.fmtKD((Number(it.price) || 0) * (Number(it.qty) || 1)) + '</b></div>';
      }).join('');
      html += '</div>';

      box.innerHTML = html;
    }).catch(function () {
      box.innerHTML = '<div class="udetail-loading">Could not load purchase history.</div>';
    });
  }

  function snapshotToArray(snap) {
    var arr = [];
    snap.forEach(function (ch) {
      var v = ch.val() || {};
      v.uid = v.uid || ch.key;
      arr.push(v);
    });
    return arr;
  }

  function attach() {
    if (attached || !App.DB) return;
    if (!App.user) return;
    attached = true;
    App.DB.ref('stats/users').on('value', function (s) {
      loadError = '';
      loaded = true;
      users = snapshotToArray(s);
      render();
      // Opened = seen: the Users badge clears and only counts sign-ins that
      // happen after this page is closed again.
      if (App.markUsersSeen) App.markUsersSeen();
    }, function (err) {
      loaded = true;
      loadError = (err && err.message) || 'The database refused this request.';
      render();
    });
  }

  function init() {
    var s = el('uSearch');
    if (s) {
      var t = null;
      s.addEventListener('input', function () {
        clearTimeout(t);
        t = setTimeout(function () {
          query = String(s.value || '').trim().toLowerCase();
          render();
        }, 120);
      });
    }

    App.onAuth(function (user) {
      if (user) attach();
    });

    // The WhatsApp fallback number lives in the shop config; re-render the
    // list once it arrives so the button is never missing.
    App.on('config', function () { if (users.length) render(); });

    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
