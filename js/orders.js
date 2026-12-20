(function () {
  'use strict';

  var orders = [];
  var filter = 'all';
  var openId = null;

  function el(id) { return document.getElementById(id); }

  var STATUS_LABEL = {
    new: '⏳ Pending',
    confirmed: '✅ Confirmed',
    shipped: '🚚 Out for delivery',
    delivered: '📦 Completed',
    cancelled: '❌ Cancelled'
  };

  // Screenshot data URLs live in their own node — fetch them once so every
  // order card can show a small payment-proof thumbnail.
  var shots = {};
  function shotUrl(o) {
    if (!o || !o.paymentScreenshot) return '';
    var raw = shots[o.id] || (typeof o.paymentScreenshot === 'string' ? o.paymentScreenshot : '');
    return App.safeImgUrl(raw);
  }

  var PAY_LABEL = {
    cod_pending: '💵 COD pending',
    wamd_verify_pending: '📲 WAMD verify pending',
    paid: '✅ Paid',
    payment_rejected: '❌ Payment rejected'
  };

  // Purane orders mein paymentStatus nahi hai — paymentMethod/status se
  // andaza lagao taake woh bhi sahi dikhen, field ko haath lagaye baghair.
  function paymentStatusOf(o) {
    if (o && PAY_LABEL[o.paymentStatus]) return o.paymentStatus;
    // Delivered COD = cash mil gaya, paid samjho. Lekin delivered WAMD bina
    // verify kiye paid NAHI dikhna chahiye — verify pending hi rahega jab
    // tak admin khud Paid na kare.
    if (o && App.orderStatus(o) === 'delivered' && o.paymentMethod !== 'wamd') return 'paid';
    return (o && o.paymentMethod === 'wamd') ? 'wamd_verify_pending' : 'cod_pending';
  }

  function payBadge(o) {
    var ps = paymentStatusOf(o);
    return '<span class="badge pay-' + ps + '">' + PAY_LABEL[ps] + '</span>';
  }

  function itemPid(it) { return (it && (it.productId || it.id)) || ''; }

  function fmtKm(v) {
    var n = Number(v);
    return (v != null && isFinite(n)) ? ' · ' + n.toFixed(1) + ' km' : '';
  }

  // Cancel/delete par stock wapas, reopen par dobara kam. stockRestored flag
  // pehle transaction se claim hota hai taake do dafa restore na ho.
  function stockLines(o) {
    var byId = {}, lines = [];
    (o.items || []).forEach(function (it) {
      var id = String(itemPid(it) || '');
      if (!id) return;
      if (!byId[id]) { byId[id] = { id: id, qty: 0, name: it.name || 'Product' }; lines.push(byId[id]); }
      byId[id].qty += Math.max(1, Number(it.qty) || 1);
    });
    return lines;
  }

  function moveStock(o, sign) {
    var done = [];
    var chain = Promise.resolve();
    stockLines(o).forEach(function (line) {
      chain = chain.then(function () {
        return App.DB.ref('products/' + line.id + '/stockQty').transaction(function (cur) {
          if (typeof cur !== 'number') return undefined; // unlimited/deleted: chhodo
          if (sign < 0 && cur < line.qty) return undefined;
          return cur + sign * line.qty;
        }).then(function (res) {
          if (res && res.committed) { done.push(line); return; }
          if (sign < 0) {
            var e = new Error(line.name + ' ka stock kam hai');
            e.stockOut = true;
            throw e;
          }
        });
      });
    });
    return chain.then(function () { return done; }).catch(function (e) {
      // Aadha kaam wapas lo taake hisaab na bigde.
      return Promise.all(done.map(function (line) {
        return App.DB.ref('products/' + line.id + '/stockQty').transaction(function (cur) {
          return typeof cur === 'number' ? cur - sign * line.qty : undefined;
        }).catch(function () {});
      })).then(function () { throw e; });
    });
  }

  function restoreStockOnce(o) {
    if (!o || o.stockDeducted !== true || o.stockRestored === true) return Promise.resolve(false);
    return App.DB.ref('orders/' + o.id + '/stockRestored').transaction(function (cur) {
      return cur === true ? undefined : true;
    }).then(function (res) {
      if (!res || !res.committed) return false;
      o.stockRestored = true;
      return moveStock(o, 1).then(function () { return true; }).catch(function (e) {
        o.stockRestored = false;
        return App.DB.ref('orders/' + o.id + '/stockRestored').set(false)
          .catch(function () {}).then(function () { throw e; });
      });
    });
  }

  // Reopen par stock dobara kam karne ka claim: stockRestored true->false
  // transaction se pehle claim karo, taake double click / doosra admin wohi
  // stock do dafa na kaat de. Claim na mile to reopen rok do.
  function claimStockDeduct(o) {
    if (!o || o.stockDeducted !== true || o.stockRestored !== true) return Promise.resolve(false);
    return App.DB.ref('orders/' + o.id + '/stockRestored').transaction(function (cur) {
      return cur === true ? false : undefined;
    }).then(function (res) {
      if (!res || !res.committed) {
        var e = new Error('Ye order pehle hi reopen ho raha hai / ho chuka hai');
        e.stockOut = true;
        throw e;
      }
      o.stockRestored = false;
      return moveStock(o, -1).then(function () { return true; }).catch(function (e) {
        // Stock kam na ho saka to claim wapas karo.
        o.stockRestored = true;
        return App.DB.ref('orders/' + o.id + '/stockRestored').set(true)
          .catch(function () {}).then(function () { throw e; });
      });
    });
  }

  // Status update fail ho jaye to pehle kiya gaya stock move ulta karo,
  // warna order active rehta aur stock galat ho jata tha.
  function rollbackStockMove(o, did, wasRestore) {
    if (!did || !o) return Promise.resolve();
    // wasRestore=true: stock wapas diya tha, ab dobara kaato.
    // wasRestore=false: reopen par kaata tha, ab wapas do.
    return moveStock(o, wasRestore ? -1 : 1).then(function () {
      o.stockRestored = !wasRestore;
      return App.DB.ref('orders/' + o.id + '/stockRestored').set(!wasRestore);
    }).catch(function () {
      // Rollback bhi na ho to flag waisa hi chhodo jo asal stock se milta
      // hai, taake agli koshish double move na kare.
    });
  }

  /* ------------------------------------------------------------------ *
   * Stats (allTime / daily / customers) — order bante waqt shop inhen
   * badhati hai, is liye cancel/delete par utna hi kam karna padega,
   * warna revenue hamesha zyada dikhta tha. statsRemoved flag pehle
   * transaction se claim hota hai taake decrement sirf ek dafa ho;
   * reopen par wohi flag ulta claim karke stats wapas badha dete hain.
   * ------------------------------------------------------------------ */
  function kuwaitDateKey(ts) {
    var t = Number(ts);
    if (!isFinite(t) || t <= 0) return App.todayKey();
    try {
      var d = new Date(new Date(t).toLocaleString('en-US', { timeZone: 'Asia/Kuwait' }));
      return d.getFullYear() + '-' + App.pad(d.getMonth() + 1) + '-' + App.pad(d.getDate());
    } catch (e) { return App.todayKey(); }
  }

  function adjustStatsNode(path, sign, total) {
    return App.DB.ref(path).transaction(function (cur) {
      if (!cur || typeof cur !== 'object') return undefined; // node hi nahi: banao mat
      var orders = Math.max(0, (Number(cur.orders) || 0) + sign);
      var revenue = Math.max(0, Math.round(((Number(cur.revenue) || 0) + sign * total) * 1000) / 1000);
      var out = {};
      for (var k in cur) out[k] = cur[k];
      out.orders = orders;
      out.revenue = revenue;
      return out;
    }).then(function (res) { return !!(res && res.committed); });
  }

  function adjustStats(o, sign) {
    var total = Math.round((Number(o.total) || 0) * 1000) / 1000;
    var donePaths = [];
    var paths = ['stats/allTime', 'stats/daily/' + kuwaitDateKey(o.createdAt)];
    var chain = Promise.resolve();
    paths.forEach(function (p) {
      chain = chain.then(function () {
        return adjustStatsNode(p, sign, total).then(function (did) {
          if (did) donePaths.push(p);
        });
      });
    });
    // Customer wala hisaab: key ka format shop taraf hai, is liye fid se
    // dhoondh kar sirf usi ek entry ko adjust karo.
    chain = chain.then(function () {
      if (!o.fid && !o.uid) return null;
      return App.DB.ref('stats/customers').once('value').then(function (s) {
        var foundKey = null;
        s.forEach(function (ch) {
          if (foundKey) return;
          var v = ch.val() || {};
          if ((o.fid && v.fid === o.fid) || (o.uid && (v.uid === o.uid || ch.key === o.uid))) {
            if (sign > 0 || (Number(v.orders) || 0) > 0) foundKey = ch.key;
          }
        });
        if (!foundKey) return null;
        var p = 'stats/customers/' + foundKey;
        return adjustStatsNode(p, sign, total).then(function (did) {
          if (did) donePaths.push(p);
        });
      });
    });
    return chain.catch(function (e) {
      // Aadha stats adjust ho gaya ho to woh bhi wapas lo.
      var undo = Promise.resolve();
      donePaths.slice().reverse().forEach(function (p) {
        undo = undo.then(function () { return adjustStatsNode(p, -sign, total).catch(function () {}); });
      });
      return undo.then(function () { throw e; });
    });
  }

  // Cancel/delete: stats ek dafa kam. Claim na mile (pehle hi kam ho chuka)
  // to false — dobara decrement kabhi nahi.
  function claimStatsRemove(o) {
    return App.DB.ref('orders/' + o.id + '/statsRemoved').transaction(function (cur) {
      return cur === true ? undefined : true;
    }).then(function (res) {
      if (!res || !res.committed) return false;
      o.statsRemoved = true;
      return adjustStats(o, -1).then(function () { return true; }).catch(function (e) {
        o.statsRemoved = false;
        return App.DB.ref('orders/' + o.id + '/statsRemoved').set(false)
          .catch(function () {}).then(function () { throw e; });
      });
    });
  }

  // Reopen: jo stats cancel par kam hue the woh wapas badhao, ek dafa.
  function claimStatsRestore(o) {
    if (!o || o.statsRemoved !== true) return Promise.resolve(false);
    return App.DB.ref('orders/' + o.id + '/statsRemoved').transaction(function (cur) {
      return cur === true ? false : undefined;
    }).then(function (res) {
      if (!res || !res.committed) return false;
      o.statsRemoved = false;
      return adjustStats(o, 1).then(function () { return true; }).catch(function (e) {
        o.statsRemoved = true;
        return App.DB.ref('orders/' + o.id + '/statsRemoved').set(true)
          .catch(function () {}).then(function () { throw e; });
      });
    });
  }

  function rollbackStatsMove(o, did, wasRemove) {
    if (!did || !o) return Promise.resolve();
    return adjustStats(o, wasRemove ? 1 : -1).then(function () {
      o.statsRemoved = !wasRemove;
      return App.DB.ref('orders/' + o.id + '/statsRemoved').set(!wasRemove);
    }).catch(function () {});
  }

  function shortId(o) { return '#' + String(o.id || '').slice(-8).toUpperCase(); }

  // Customer dialables — Kuwait local numbers become wa.me/965… like the
  // order modal does, so both paths always agree.
  function waNum(phone) {
    // 00965… wala number bhi sahi bane — common.js ka ek hi normalizer.
    if (App.waNum) return App.waNum(phone);
    var n = String(phone || '').replace(/[^0-9]/g, '');
    if (n.indexOf('00') === 0) n = n.slice(2);
    if (n.length === 8) n = '965' + n;
    else if (n.length === 9 && n[0] === '0') n = '965' + n.slice(1);
    return n;
  }

  function quickActions(o) {
    var cust = o.customer || {};
    var phone = String(cust.phone || '').replace(/[^\d+]/g, '');
    var wa = waNum(cust.phone);
    var mail = String(o.email || cust.email || '').trim();
    var msg = '';
    try { msg = App.buildWaMessage(o, App.state.config || {}); } catch (e) {}
    return '<div class="oc-acts">' +
      (phone
        ? '<a class="oc-act" href="tel:' + App.esc(phone) + '" data-stop="1" title="Call customer">📞 Call</a>'
        : '') +
      (mail
        ? '<a class="oc-act" href="mailto:' + App.esc(mail) + '?subject=' +
            encodeURIComponent('Order ' + shortId(o)) + '" data-stop="1" title="Email customer">✉️ Email</a>'
        : '') +
      (wa
        ? '<a class="oc-act" href="https://wa.me/' + App.esc(wa) +
            (msg ? '?text=' + encodeURIComponent(msg) : '') +
            '" target="_blank" rel="noopener" data-stop="1" title="WhatsApp customer">💬 WhatsApp</a>'
        : '') +
      '<button type="button" class="oc-act oc-del" data-act="del" data-stop="1" title="Delete this order">🗑 Delete</button>' +
    '</div>';
  }

  function deleteOrder(id) {
    var o = findOrder(id);
    if (!o) return;
    var label = shortId(o) + ' — ' + ((o.customer || {}).name || 'customer');
    if (!confirm('Delete order ' + label + '?\n\nIt is removed from this panel AND from the customer\'s tracker. This cannot be undone.')) return;
    var didStock = false;
    var didStats = false;
    var restoreP = App.orderStatus(o) === 'delivered'
      ? Promise.resolve(false) : restoreStockOnce(o);
    restoreP.then(function (did) {
      didStock = !!did;
      // Delete par stats bhi kam — lekin cancelled order ke stats cancel
      // par pehle hi kam ho chuke hon to claim nahi milega, double nahi hoga.
      return claimStatsRemove(o);
    }).then(function (did) {
      didStats = !!did;
      return Promise.all([
        App.DB.ref('orders/' + id).set(null),
        App.DB.ref('order_shots/' + id).set(null)
      ]);
    }).then(function () {
      if (App.logAction) App.logAction('order-delete', label);
      App.toast('Order deleted ✓', 'ok');
      if (openId === id) closeModal();
    }).catch(function (e) {
      // Order asal mein delete ho gaya ho aur sirf screenshot wala hissa
      // fail hua ho to rollback mat karo — warna aadha order wapas ban
      // jayega. Pehle check karo order bacha hai ya nahi.
      App.DB.ref('orders/' + id).once('value').then(function (s) {
        if (!s.exists()) {
          App.DB.ref('order_shots/' + id).set(null).catch(function () {});
          if (App.logAction) App.logAction('order-delete', label);
          App.toast('Order deleted ✓', 'ok');
          if (openId === id) closeModal();
          return null;
        }
        return rollbackStatsMove(o, didStats, true).then(function () {
          return rollbackStockMove(o, didStock, true);
        }).then(function () {
          App.toast('Delete failed: ' + e.message, 'err');
        });
      }).catch(function () {
        App.toast('Delete failed: ' + e.message, 'err');
      });
    });
  }

  function itemSummary(o) {
    return (o.items || []).map(function (i) { return i.name + ' ×' + i.qty; }).join(', ');
  }

  function render() {
    var list = orders.filter(function (o) {
      return filter === 'all' || App.orderStatus(o) === filter;
    });
    list.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });

    el('ordCount').textContent = 'showing ' + list.length + ' of ' + orders.length;
    el('ordSub').textContent = App.connected
      ? 'Live from the website — times in Kuwait'
      : 'Connecting to Firebase…';

    if (!list.length) {
      el('oList').innerHTML = '<div class="empty-box"><div class="big">🧾</div><b>No ' +
        (filter === 'all' ? '' : (STATUS_LABEL[filter] || filter) + ' ') + 'orders</b>' +
        'New website orders appear here instantly.<div style="margin-top:14px">' +
        '<a class="btn btn-ghost" href="index.html">← Back to dashboard</a></div></div>';
      return;
    }

    el('oList').innerHTML = '<div class="olist">' + list.map(function (o) {
      var st = App.orderStatus(o);
      var cust = o.customer || {};
      var items = o.items || [];
      var qty = items.reduce(function (s, i) { return s + Number(i.qty || 1); }, 0);
      var shot = shotUrl(o);
      return '<div class="ocard" data-id="' + App.esc(o.id) + '">' +
        '<div class="oc-main">' +
          '<div class="oc-l">' +
            '<div class="oc-top">' +
              '<b>' + shortId(o) + '</b> ' +
              '<span class="badge ' + App.esc(st) + '">' + App.esc(STATUS_LABEL[st] || st) + '</span>' +
              payBadge(o) +
              (o.whatsappSent ? '<span class="badge wa">💬 WhatsApp</span>' : '') +
            '</div>' +
            '<div class="oc-cust">' + App.esc(cust.name || 'Customer') + ' · ' + App.esc(cust.phone || '—') + '</div>' +
            (cust.address ? '<div class="oc-addr">📍 ' + App.esc(cust.address) + '</div>' : '') +
            '<div class="oc-items">' + App.esc(itemSummary(o)) + '</div>' +
            '<div class="oc-meta">' + App.fmtDate(o.createdAt) + ' · ' + items.length +
              (items.length === 1 ? ' item' : ' items') + ' · ' + qty + ' pc' +
              ' · ' + (o.paymentMethod === 'wamd' ? '📲 WAMD' : '💵 COD') +
              fmtKm(o.distanceKm) +
            '</div>' +
          '</div>' +
          '<div class="oc-r">' +
            '<div class="oc-total">' + App.fmtKD(o.total) + '</div>' +
            (o.paymentScreenshot
              ? '<div class="oc-shot" data-shot="' + App.esc(o.id) + '" title="Payment screenshot">' +
                  (shot ? '<img src="' + App.esc(shot) + '" alt="payment screenshot">' : '<span>📸</span>') +
                '</div>'
              : '') +
            // COD Paid button card par bhi kaam kare — screenshot ho ya na
            // ho, aur cancelled order par nahi. data-stop zaroori hai warna
            // click card ka modal khol deta tha, Paid hota hi nahi tha.
            (o.paymentMethod !== 'wamd' && paymentStatusOf(o) !== 'paid' && st !== 'cancelled'
              ? '<div class="pay-acts"><button type="button" class="btn btn-pri btn-sm" data-payact="paid" data-stop="1">✅ COD Cash Mila — Paid</button></div>' : '') +
            '<button class="btn btn-ghost btn-sm oc-open">View ▸</button>' +
          '</div>' +
        '</div>' +
        quickActions(o) +
      '</div>';
    }).join('') + '</div>';

    $$('.ocard').forEach(function (c) {
      c.addEventListener('click', function () {
        openOrder(c.getAttribute('data-id'));
      });
      $$('[data-stop]', c).forEach(function (a) {
        a.addEventListener('click', function (e) {
          e.stopPropagation();
          if (a.getAttribute('data-act') === 'del') deleteOrder(c.getAttribute('data-id'));
          if (a.getAttribute('data-payact')) {
            setPaymentStatus(c.getAttribute('data-id'), a.getAttribute('data-payact'));
          }
        });
      });
    });
  }

  function findOrder(id) {
    for (var i = 0; i < orders.length; i++) if (orders[i].id === id) return orders[i];
    return null;
  }

  function openOrder(id) {
    var o = findOrder(id);
    if (!o) return;
    openId = id;
    var cfg = App.state.config || {};
    var cust = o.customer || {};
    var st = App.orderStatus(o);

    el('omTitle').textContent = 'Order ' + shortId(o) + ' — ' + (STATUS_LABEL[st] || st);

    var items = (o.items || []).map(function (it) {
      var thumb = it.image ? App.mediaThumb(it.image, 120) : '';
      return '<tr>' +
        '<td style="width:56px">' + (thumb ? '<img class="mini" src="' + App.esc(thumb) + '" alt="">' : '📦') + '</td>' +
        '<td>' + App.esc(it.name) +
          (itemPid(it) ? '<br><small class="muted-v">#' + App.esc(String(itemPid(it)).slice(-8).toUpperCase()) + '</small>' : '') +
        '</td>' +
        '<td>×' + Number(it.qty || 1) + '</td>' +
        '<td style="text-align:right"><b>' + App.fmtKD(Number(it.price) * Number(it.qty)) + '</b></td>' +
      '</tr>';
    }).join('');

    var mapUrl = App.safeMapUrl(cust.lat, cust.lng);

    var transfer = o.paymentTransferId ? '<div class="field"><label>WAMD Transfer ID</label><div class="val"><b>' + App.esc(o.paymentTransferId) + '</b></div></div>' : '';
    var shot = o.paymentScreenshot
      ? '<div class="field"><label>Payment screenshot</label><div id="shotBox"><div class="empty-box" style="padding:14px"><b>Loading screenshot…</b></div></div></div>'
      : '<div class="field"><label>Payment screenshot</label><div class="val muted-v">Not uploaded — ' +
        (o.paymentMethod === 'wamd' ? 'WAMD payment without proof' : 'Cash on Delivery') + '</div></div>';

    var acct = (o.uid || o.email || o.uname)
      ? '<div class="ord-acct">👤 <b>' + App.esc(o.uname || o.email || 'Signed-in customer') + '</b>' +
        (o.email && o.uname ? '<span>' + App.esc(o.email) + '</span>' : '') +
        (o.uid ? '<span class="badge google">Google · ' + App.esc(String(o.uid).slice(0, 10)) + '…</span>' : '') +
        (o.fid && o.fid !== o.uid ? '<span class="badge">Device · ' + App.esc(String(o.fid).slice(0, 10)) + '…</span>' : '') +
        '</div>'
      : '<div class="ord-acct">👤 <span class="dl-empty">Placed without an account — order taken before Google sign-in became required.</span></div>';

    var plan =
      '<div class="dl-plan">' +
        '<div class="dl-title">🚚 Delivery plan (shown to the customer)</div>' +
        '<div class="row2">' +
          '<div class="field"><label for="dlDate">Delivery date</label>' +
            '<input id="dlDate" type="date" value="' + App.esc(o.deliveryDate || '') + '"></div>' +
          '<div class="field"><label for="dlTime">Delivery time</label>' +
            '<input id="dlTime" type="time" value="' + App.esc(o.deliveryTime || '') + '"></div>' +
        '</div>' +
        '<div class="field"><label for="dlNote">Message for the customer</label>' +
          '<input id="dlNote" type="text" maxlength="140" placeholder="e.g. Rider will call before arriving" value="' + App.esc(o.deliveryNote || '') + '"></div>' +
        '<div class="dl-hint">' + (o.deliveryDate
          ? 'The customer sees this date, time and message with a live countdown.'
          : 'Leave the date empty to keep the default promise: delivery within 24 hours.') + '</div>' +
        '<div class="dl-actions">' +
          '<button class="btn btn-pri btn-sm" id="dlSave" type="button">💾 Save delivery plan</button>' +
          ((o.deliveryDate || o.deliveryTime || o.deliveryNote)
            ? '<button class="btn btn-ghost btn-sm" id="dlClear" type="button">Clear</button>' : '') +
        '</div>' +
        '<div class="dl-saved" id="dlSaved" hidden>Saved — the customer sees it right away ✓</div>' +
      '</div>';

    el('omBody').innerHTML = acct +
      '<div class="row2">' +
        '<div class="field"><label>Placed</label><div class="val">' + App.fmtDate(o.createdAt) + '</div></div>' +
        '<div class="field"><label>Payment</label><div class="val">' +
          (o.paymentMethod === 'wamd' ? '📲 WAMD (prepaid)' : '💵 Cash on Delivery') +
          ' ' + payBadge(o) +
          (o.paymentMethod === 'wamd'
            ? '<div class="pay-acts">' +
              (paymentStatusOf(o) !== 'paid'
                ? '<button type="button" class="btn btn-pri btn-sm" data-payact="paid">✅ WAMD Verify — Paid</button>' : '') +
              (paymentStatusOf(o) !== 'payment_rejected'
                ? '<button type="button" class="btn btn-danger btn-sm" data-payact="payment_rejected">❌ Payment Reject</button>' : '') +
              '</div>'
            : (paymentStatusOf(o) !== 'paid' && st !== 'cancelled'
              ? '<div class="pay-acts">' +
                '<button type="button" class="btn btn-pri btn-sm" data-payact="paid">✅ COD Cash Mila — Paid</button>' +
                '</div>'
              : '')) +
          '</div></div>' +
      '</div>' +
      '<div class="field"><label>Items (' + (o.items || []).length + ' product' +
        ((o.items || []).length === 1 ? '' : 's') + ')</label>' +
        '<div class="tbl-wrap"><table class="tbl">' + items + '</table></div></div>' +
      '<div class="row2">' +
        '<div class="field"><label>Subtotal</label><div class="val">' + App.fmtKD(o.subtotal) + '</div></div>' +
        '<div class="field"><label>Delivery' +
          (fmtKm(o.distanceKm) ? ' (' + fmtKm(o.distanceKm).slice(3) + ')' : '') + '</label>' +
          '<div class="val">' + App.fmtKD(o.deliveryFee) + '</div></div>' +
      '</div>' +
      '<div class="field"><label>Total</label><div class="val big-v">' + App.fmtKD(o.total) + '</div></div>' +
      '<div class="row2">' +
        '<div class="field"><label>Customer</label><div class="val">' +
          App.esc(cust.name || '—') + '<br>' + App.esc(cust.phone || '—') + '</div></div>' +
        '<div class="field"><label>Address</label><div class="val">' + App.esc(cust.address || 'not specified') +
          (mapUrl ? '<br><a href="' + App.esc(mapUrl) + '" target="_blank" rel="noopener">📍 Open in Google Maps</a>' : '') +
        '</div></div>' +
      '</div>' +
      '<div class="row2">' +
        '<div class="field"><label>Status</label><div class="val">' +
          '<span class="badge ' + App.esc(st) + '">' + App.esc(STATUS_LABEL[st] || st) + '</span></div></div>' +
        '<div class="field"><label>WhatsApp hand-off</label><div class="val">' +
          (o.whatsappSent ? '🟢 Sent to shop chat' : '⚪ Not sent yet') + '</div></div>' +
      '</div>' + plan + transfer + shot;

    $$('#omBody [data-payact]').forEach(function (b) {
      b.addEventListener('click', function () { setPaymentStatus(openId, b.getAttribute('data-payact')); });
    });

    var dlSave = el('dlSave');
    if (dlSave) dlSave.addEventListener('click', function () { savePlan(false); });
    var dlClear = el('dlClear');
    if (dlClear) dlClear.addEventListener('click', function () { savePlan(true); });

    var shopWaText = '';
    try { shopWaText = App.buildWaMessage(o, cfg); } catch (e) {}
    var shopLink = App.waLink(cfg.whatsappNumber || cfg.ownerPhone, shopWaText);
    var custNum = waNum(cust.phone);
    var custLink = custNum ? 'https://wa.me/' + custNum : null;

    el('omFoot').innerHTML =
      (st === 'new' ? '<button class="btn btn-ghost" data-act="confirmed">✅ Confirm</button>' : '') +
      (st === 'confirmed' ? '<button class="btn btn-ghost" data-act="shipped">🚚 Out for delivery</button>' : '') +
      (st === 'shipped' || st === 'confirmed' ? '<button class="btn btn-pri" data-act="delivered">📦 Mark Delivered</button>' : '') +
      (st !== 'cancelled' && st !== 'delivered'
        ? '<button class="btn btn-danger" data-act="cancelled">❌ Cancel order</button>' : '') +
      (st === 'cancelled' || st === 'delivered' ? '<button class="btn btn-ghost" data-act="new">↩ Reopen as new</button>' : '') +
      (shopLink ? '<a class="btn btn-ghost" href="' + shopLink + '" target="_blank" rel="noopener">📲 WhatsApp order</a>' : '') +
      (custLink ? '<a class="btn btn-ghost" href="' + custLink + '" target="_blank" rel="noopener">💬 Chat customer</a>' : '') +
      '<button class="btn btn-ghost" data-act="close">Close</button>';

    $$('#omFoot [data-act]').forEach(function (b) {
      b.addEventListener('click', function () {
        var act = b.getAttribute('data-act');
        if (act === 'close') { closeModal(); return; }
        // Destructive / hard-to-reverse status jumps get a confirmation so a
        // stray tap never cancels a live order or wipes the delivery plan.
        if (act === 'cancelled' || act === 'delivered' || act === 'new') {
          var words = {
            cancelled: 'Cancel this order? The customer will see it as cancelled.',
            delivered: 'Mark this order as delivered/completed?',
            new: 'Reopen this order as new? The delivery plan will be cleared.'
          };
          if (!window.confirm(words[act] || 'Change this order status?')) return;
        }
        setStatus(openId, act);
      });
    });

    el('mMask').classList.add('on');
    el('oModal').classList.add('on');

    if (o.paymentScreenshot) {
      var box = document.getElementById('shotBox');
      if (box) {
        var cached = shotUrl(o);
        if (cached) {
          box.innerHTML = '<a href="' + App.esc(cached) + '" target="_blank" rel="noopener">' +
            '<img class="shot" src="' + App.esc(cached) + '" alt="payment screenshot"></a>';
        } else {
        App.DB.ref('order_shots/' + o.id).once('value').then(function (s) {
          var d = App.safeImgUrl(s.val());
          if (d) {
            box.innerHTML = '<a href="' + App.esc(d) + '" target="_blank" rel="noopener">' +
              '<img class="shot" src="' + App.esc(d) + '" alt="payment screenshot"></a>';
          } else {
            box.innerHTML = '<div class="empty-box" style="padding:14px"><b>Screenshot not found</b>It may have been removed.</div>';
          }
        }).catch(function () {
          box.innerHTML = '<div class="empty-box" style="padding:14px"><b>Could not load screenshot</b></div>';
        });
        }
      }
    }
  }

  var deepLinkDone = false;

  function closeModal() {
    el('mMask').classList.remove('on');
    el('oModal').classList.remove('on');
    openId = null;
    // ?o= wala link band karne ke baad URL se hata do, warna agla live
    // update modal dobara khol deta tha.
    deepLinkDone = true;
    try {
      var u = new URL(location.href);
      if (u.searchParams.has('o')) {
        u.searchParams.delete('o');
        history.replaceState(null, '', u.pathname + (u.searchParams.toString() ? '?' + u.searchParams.toString() : '') + u.hash);
      }
    } catch (e) {}
  }

  function savePlan(clear) {
    if (!openId) return;
    var d = '', t = '', n = '';
    if (!clear) {
      d = el('dlDate') ? el('dlDate').value : '';
      t = el('dlTime') ? el('dlTime').value : '';
      n = el('dlNote') ? (el('dlNote').value || '').trim() : '';
    }
    var patch = {
      deliveryDate: d || null,
      deliveryTime: t || null,
      deliveryNote: n || null,
      updatedAt: firebase.database.ServerValue.TIMESTAMP
    };
    if (clear && el('dlDate')) el('dlDate').value = '';
    if (clear && el('dlTime')) el('dlTime').value = '';
    if (clear && el('dlNote')) el('dlNote').value = '';

    App.DB.ref('orders/' + openId).update(patch).then(function () {
      var saved = el('dlSaved');
      if (saved) saved.hidden = false;
      var ord = findOrder(openId);
      if (App.logAction) App.logAction('order-delivery', shortId(ord || { id: openId }) + (clear ? ' — plan cleared' : ' — plan set for ' + (d || 'TBD')));
      App.toast(clear ? 'Delivery plan cleared ✓' : 'Delivery plan saved ✓', 'ok');
    }).catch(function (e) {
      App.toast('Could not save: ' + (e.message || 'try again'), 'err');
    });
  }

  function setPaymentStatus(id, ps) {
    var o = findOrder(id);
    if (!o || (ps !== 'paid' && ps !== 'payment_rejected')) return;
    if (ps === 'payment_rejected' &&
        !window.confirm('WAMD payment reject kar dein? Customer ko dobara payment/screenshot bhejna hoga.')) return;
    var patch = {
      paymentStatus: ps,
      updatedAt: firebase.database.ServerValue.TIMESTAMP
    };
    if (ps === 'paid') patch.paymentVerifiedAt = firebase.database.ServerValue.TIMESTAMP;
    if (ps === 'payment_rejected') patch.paymentRejectedAt = firebase.database.ServerValue.TIMESTAMP;
    App.DB.ref('orders/' + id).update(patch).then(function () {
      o.paymentStatus = ps;
      if (App.logAction) App.logAction('order-payment', shortId(o) + ' → ' + PAY_LABEL[ps]);
      App.toast(ps === 'paid'
        ? (o.paymentMethod === 'wamd' ? 'WAMD payment verified — Paid ✓' : 'COD cash mila — Paid ✓')
        : 'Payment rejected', ps === 'paid' ? 'ok' : 'err');
      render();
      if (openId === id) openOrder(id);
    }).catch(function (e) {
      App.toast('Update failed: ' + e.message, 'err');
    });
  }

  var statusBusy = {};

  function setStatus(id, st) {
    if (!id || statusBusy[id]) return; // double click par do dafa kaam nahi
    var ord0 = findOrder(id);
    if (!ord0) return;
    var prevSt = App.orderStatus(ord0);
    if (prevSt === st) return;
    statusBusy[id] = true;

    var patch = {
      status: st,
      updatedAt: firebase.database.ServerValue.TIMESTAMP
    };
    if (st === 'confirmed') patch.confirmedAt = firebase.database.ServerValue.TIMESTAMP;
    if (st === 'shipped') patch.shippedAt = firebase.database.ServerValue.TIMESTAMP;
    if (st === 'delivered') {
      patch.deliveredAt = firebase.database.ServerValue.TIMESTAMP;
      // COD delivered = cash mila. WAMD delivered par paymentStatus haath
      // mat lagao — verify pending hi rahega jab tak admin Paid na kare.
      if (ord0.paymentMethod !== 'wamd') {
        patch.paymentStatus = 'paid';
        patch.paymentVerifiedAt = firebase.database.ServerValue.TIMESTAMP;
      }
    }
    if (st === 'new') {
      patch.confirmedAt = null;
      patch.shippedAt = null;
      patch.deliveredAt = null;
      // Reopen par purana delivery plan saaf — customer ko purani date/
      // time/message dobara nahi dikhna chahiye.
      patch.deliveryDate = null;
      patch.deliveryTime = null;
      patch.deliveryNote = null;
    }

    var didStock = false;   // stock move hua?
    var stockWasRestore = false;
    var didStats = false;   // stats adjust hua?
    var statsWasRemove = false;
    var statusWritten = false;

    var prep = Promise.resolve();
    if (st === 'cancelled') {
      prep = restoreStockOnce(ord0).then(function (did) {
        didStock = !!did;
        stockWasRestore = true;
        if (did) patch.stockRestored = true;
        return claimStatsRemove(ord0);
      }).then(function (did) {
        didStats = !!did;
        statsWasRemove = true;
        if (did) patch.statsRemoved = true;
      });
    } else if (st === 'new') {
      // Cancelled se reopen: stock claim karke dobara kaato (double-deduct
      // claim rokta hai). Delivered se reopen par stock pehle hi kata hua
      // hai, claim nahi milega aur dobara nahi katega.
      prep = claimStockDeduct(ord0).then(function (did) {
        didStock = !!did;
        stockWasRestore = false;
        if (did) patch.stockRestored = false;
        return claimStatsRestore(ord0);
      }).then(function (did) {
        didStats = !!did;
        statsWasRemove = false;
        if (did) patch.statsRemoved = false;
      });
    }

    prep.then(function () {
      return App.DB.ref('orders/' + id).update(patch);
    }).then(function () {
      statusWritten = true;
      statusBusy[id] = false;
      var ord = findOrder(id);
      if (App.logAction) App.logAction('order-status', shortId(ord || { id: id }) + ' → ' + (STATUS_LABEL[st] || st));
      App.toast('Order → ' + (STATUS_LABEL[st] || st) + ' ✓', 'ok');
      closeModal();
    }).catch(function (e) {
      statusBusy[id] = false;
      if (statusWritten) return;
      // Status nahi badla to pehle kiye gaye stock/stats move ultay karo,
      // warna hisaab bigad jata tha.
      rollbackStatsMove(ord0, didStats, statsWasRemove).then(function () {
        return rollbackStockMove(ord0, didStock, stockWasRestore);
      }).then(function () {
        App.toast(e && e.stockOut ? e.message + ' — status change nahi hua' : 'Update failed: ' + (e && e.message ? e.message : 'try again'), 'err');
      });
    });
  }

  function bindStatic() {
    $$('#statusChips .chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        $$('#statusChips .chip').forEach(function (c) { c.classList.remove('on'); });
        chip.classList.add('on');
        filter = chip.getAttribute('data-st');
        render();
      });
    });

    el('omClose').addEventListener('click', closeModal);
    el('mMask').addEventListener('click', function () {
      if (el('oModal').classList.contains('on')) closeModal();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && el('oModal').classList.contains('on')) closeModal();
    });
  }

  bindStatic();

  App.onAuth(function () {
    var DB = App.DB;
    DB.ref('order_shots').limitToLast(60).on('value', function (s) {
      shots = s.val() || {};
      render();
    });
    DB.ref('orders').orderByChild('createdAt').limitToLast(200).on('value', function (s) {
      orders = [];
      s.forEach(function (ch) {
        var v = ch.val() || {};
        v.id = v.id || ch.key;
        orders.push(v);
      });
      render();
      // Everything on screen is now "seen", so the sidebar badge empties.
      if (App.markOrdersSeen) App.markOrdersSeen();

      if (!openId && !deepLinkDone) {
        try {
          var want = new URLSearchParams(location.search).get('o');
          if (want && findOrder(want)) {
            // Sirf ek dafa kholo; band karne ke baad dobara nahi.
            deepLinkDone = true;
            openOrder(want);
          } else if (!want) {
            deepLinkDone = true;
          }
        } catch (e) { deepLinkDone = true; }
      }
    });
  });
})();
