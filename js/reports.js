(function () {
  'use strict';

  var rows = [];
  var status = 'all';

  function el(id) { return document.getElementById(id); }

  function day(v) { return v ? new Date(v + 'T00:00:00').getTime() : null; }

  function filtered() {
    var a = day(el('from').value);
    var b = day(el('to').value);
    b = b == null ? null : b + 86400000;
    return rows.filter(function (o) {
      var t = Number(o.createdAt) || 0;
      return (!a || t >= a) && (!b || t < b) &&
        (status === 'all' || App.orderStatus(o) === status);
    });
  }

  function render() {
    var list = filtered();
    var rev = 0;
    var items = 0;
    var top = {};
    list.forEach(function (o) {
      // Cancelled order revenue/items mein nahi gina jayega — paisa aaya
      // hi nahi. Order count mein woh phir bhi dikhega.
      if (App.orderStatus(o) === 'cancelled') return;
      rev += Number(o.total) || 0;
      (o.items || []).forEach(function (i) {
        items += Number(i.qty) || 0;
        top[i.name] = (top[i.name] || 0) + (Number(i.qty) || 0);
      });
    });
    el('rOrders').textContent = list.length;
    el('rRevenue').textContent = rev.toFixed(3);
    el('rItems').textContent = items;
    var names = Object.keys(top).sort(function (a, b) { return top[b] - top[a]; });
    el('topProducts').innerHTML = names.length
      ? '<div class="tbl-wrap"><table class="tbl"><tr><th>Product</th><th>Quantity</th></tr>' +
        names.map(function (n) {
          return '<tr><td>' + App.esc(n) + '</td><td><b>' + top[n] + '</b></td></tr>';
        }).join('') + '</table></div>'
      : '<div class="empty-box"><b>No matching orders</b>Adjust the date or status filter.</div>';
  }

  // CSV formula injection rokna: cell =, +, -, @, tab ya CR se shuru ho to
  // Excel/Sheets usay formula chala sakta hai. Aage apostrophe laga do taake
  // woh seedha text bane.
  function csvCell(v) {
    var s = String(v == null ? '' : v);
    if (/^[\s]*[=+\-@\t\r|%]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function exportCsv() {
    var csv = 'Order,Date,Customer,Phone,Status,Payment,Total\n';
    filtered().forEach(function (o) {
      var c = o.customer || {};
      csv += [o.id, App.fmtDate(o.createdAt), c.name, c.phone,
        App.orderStatus(o), o.paymentMethod, Number(o.total || 0).toFixed(3)
      ].map(csvCell).join(',') + '\n';
    });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'sit-cover-report.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  $$('#reportStatus .chip').forEach(function (b) {
    b.addEventListener('click', function () {
      $$('#reportStatus .chip').forEach(function (x) { x.classList.remove('on'); });
      b.classList.add('on');
      status = b.getAttribute('data-status');
      render();
    });
  });
  ['from', 'to'].forEach(function (id) { el(id).addEventListener('change', render); });
  el('exportBtn').addEventListener('click', exportCsv);

  App.onAuth(function () {
    App.DB.ref('orders').limitToLast(1000).on('value', function (s) {
      rows = [];
      s.forEach(function (c) {
        var o = c.val() || {};
        o.id = o.id || c.key;
        rows.push(o);
      });
      render();
    }, function (e) {
      console.warn('reports orders', e);
      App.toast('Reports load nahi hue — permission ya internet check karo.', 'err');
    });
  });
})();
