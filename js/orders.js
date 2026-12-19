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
    if (o && App.orderStatus(o) === 'delivered') return 'paid';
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

  function shortId(o) { return '#' + String(o.id || '').slice(-8).toUpperCase(); }

  // Customer dialables — Kuwait local numbers become wa.me/965… like the
  // order modal does, so both paths always agree.
  function waNum(phone) {
    var n = String(phone || '').replace(/[^0-9]/g, '');
    if (!n) return '';
    if (n.length === 8) n = '965' + n; else if (n[0] === '0') n = '965' + n.slice(1);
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
    var restoreP = App.orderStatus(o) === 'delivered'
      ? Promise.resolve(false) : restoreStockOnce(o);
    restoreP.then(function () {
      return Promise.all([
        App.DB.ref('orders/' + id).set(null),
        App.DB.ref('order_shots/' + id).set(null)
      ]);
    }).then(function () {
      if (App.logAction) App.logAction('order-delete', label);
      App.toast('Order deleted ✓', 'ok');
      if (openId === id) closeModal();
    }).catch(function (e) {
      App.toast('Delete failed: ' + e.message, 'err');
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
              : (paymentStatusOf(o) !== 'paid'
                ? '<div class="pay-acts"><button type="button" class="btn btn-pri btn-sm" data-payact="paid">✅ COD Cash Mila — Paid</button></div>' : '')) +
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
            : '') +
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
    var custNum = String(cust.phone || '').replace(/[^0-9]/g, '');
    if (custNum && custNum.length === 8) custNum = '965' + custNum; else if (custNum && custNum[0] === '0') custNum = '965' + custNum.slice(1);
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

  function closeModal() {
    el('mMask').classList.remove('on');
    el('oModal').classList.remove('on');
    openId = null;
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
      App.toast(ps === 'paid' ? 'WAMD payment verified — Paid ✓' : 'Payment rejected', ps === 'paid' ? 'ok' : 'err');
      render();
      if (openId === id) openOrder(id);
    }).catch(function (e) {
      App.toast('Update failed: ' + e.message, 'err');
    });
  }

  function setStatus(id, st) {
    if (!id) return;
    var patch = {
      status: st,
      updatedAt: firebase.database.ServerValue.TIMESTAMP
    };
    if (st === 'confirmed') patch.confirmedAt = firebase.database.ServerValue.TIMESTAMP;
    if (st === 'shipped') patch.shippedAt = firebase.database.ServerValue.TIMESTAMP;
    if (st === 'delivered') { patch.deliveredAt = firebase.database.ServerValue.TIMESTAMP; var _o=findOrder(id); if (_o && _o.paymentMethod !== 'wamd') { patch.paymentStatus='paid'; patch.paymentVerifiedAt=firebase.database.ServerValue.TIMESTAMP; } }
    if (st === 'new') {
      patch.confirmedAt = null;
      patch.shippedAt = null;
      patch.deliveredAt = null;
    }
    var ord0 = findOrder(id);
    var prevSt = ord0 ? App.orderStatus(ord0) : '';
    var stockP = Promise.resolve();
    if (st === 'cancelled' && ord0) {
      stockP = restoreStockOnce(ord0).then(function (did) {
        if (did) patch.stockRestored = true;
      });
    } else if (st === 'new' && prevSt === 'cancelled' && ord0 &&
               ord0.stockDeducted === true && ord0.stockRestored === true) {
      // Reopen par stock dobara kam karo; kam ho to reopen roko.
      stockP = moveStock(ord0, -1).then(function () {
        patch.stockRestored = false;
        ord0.stockRestored = false;
      });
    }
    stockP.then(function () {
      return App.DB.ref('orders/' + id).update(patch);
    }).then(function () {
      var ord = findOrder(id);
      if (App.logAction) App.logAction('order-status', shortId(ord || { id: id }) + ' → ' + (STATUS_LABEL[st] || st));
      App.toast('Order → ' + (STATUS_LABEL[st] || st) + ' ✓', 'ok');
      closeModal();
    }).catch(function (e) {
      App.toast(e && e.stockOut ? e.message + ' — status change nahi hua' : 'Update failed: ' + e.message, 'err');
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

      if (!openId) {
        try {
          var want = new URLSearchParams(location.search).get('o');
          if (want) openOrder(want);
        } catch (e) {}
      }
    });
  });
})();
