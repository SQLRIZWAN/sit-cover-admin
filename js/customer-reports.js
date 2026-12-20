(function () {
  'use strict';

  var box = document.getElementById('reportList');

  function render(list) {
    if (!list.length) {
      box.innerHTML = '<div class="empty-box"><b>No customer reports</b>' +
        'Reports submitted from the website will appear here.</div>';
      return;
    }

    box.innerHTML = '<div class="olist">' + list.map(function (r) {
      var resolved = r.status === 'resolved';
      var shot = r.image
        ? '<button type="button" class="rp-thumb" data-img="' + App.esc(App.safeImgUrl ? App.safeImgUrl(r.image) : '') +
          '" data-alt="' + App.esc(r.name || 'Report') + ' screenshot" title="Open screenshot full size">' +
          '<img src="' + App.esc(App.safeImgUrl ? App.safeImgUrl(r.image) : '') + '" alt="report screenshot" loading="lazy"></button>'
        : '';
      return '<div class="ocard">' +
        '<div class="oc-main">' +
          '<div class="oc-l">' +
            '<b>' + App.esc(r.type || 'Report') + '</b> ' +
            '<span class="badge ' + (resolved ? 'delivered' : 'new') + '">' +
              (resolved ? 'Resolved' : 'New') + '</span>' +
            '<div class="oc-cust">' + App.esc(r.name || 'Anonymous') +
              (r.phone ? ' · ' + App.esc(r.phone) : '') + '</div>' +
            '<div class="oc-items">' + App.esc(r.message || '') + '</div>' +
            '<div class="oc-meta">' + App.fmtDate(r.createdAt) + '</div>' +
            (shot ? '<div class="rp-shots">' + shot + '</div>' : '') +
          '</div>' +
          '<div class="oc-r">' +
            (resolved ? '' :
              '<button class="btn btn-pri btn-sm" data-id="' + App.esc(r.id) + '">Mark resolved</button>') +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('') + '</div>';

    box.querySelectorAll('[data-id]').forEach(function (b) {
      b.addEventListener('click', function () {
        var rid = b.getAttribute('data-id');
        if (!confirm('Mark this customer report as resolved?')) return;
        b.disabled = true;
        App.DB.ref('reports/' + rid).update({ status: 'resolved' }).then(function () {
          if (App.logAction) App.logAction('report-resolve', 'Report ' + String(rid || '').slice(-8) + ' marked resolved');
          App.toast('Report marked resolved ✓', 'ok');
        }).catch(function (e) {
          b.disabled = false;
          App.toast('Resolve nahi hua: ' + (e && e.message ? e.message : 'dobara try karo'), 'err');
        });
      });
    });
    // Screenshot opens full size instead of being squeezed into the card.
    box.querySelectorAll('[data-img]').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        App.viewImage(b.getAttribute('data-img'), b.getAttribute('data-alt'));
      });
    });
  }

  App.onAuth(function () {
    App.DB.ref('reports').limitToLast(200).on('value', function (s) {
      var list = [];
      s.forEach(function (c) { var r = c.val() || {}; r.id = c.key; list.unshift(r); });
      render(list);
    }, function (e) {
      console.warn('customer reports', e);
      box.innerHTML = '<div class="empty-box"><b>Reports load nahi hue</b>' +
        App.esc((e && e.message) || 'Permission ya internet check karke page refresh karo.') + '</div>';
      App.toast('Customer reports load nahi hue', 'err');
    });
  });
})();
