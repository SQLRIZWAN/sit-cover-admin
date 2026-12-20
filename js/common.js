(function () {
  'use strict';

  var App = window.App = {
    state: { config: null, categories: {}, products: {} },
    hubs: { config: [], categories: [], products: [], auth: [] },
    loaded: { config: false, categories: false, products: false },
    user: null,
    connected: false,
    fbTried: false,
    authFlushed: false
  };

  var $ = App.$ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = App.$$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  window.$ = $;
  window.$$ = $$;

  App.esc = function (v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  };

  // Customer-supplied image URLs (payment screenshot, report image, user
  // photo) are only ever rendered when they are https: or a raster
  // data:image. javascript:/http:/data:text etc. never reach src/href.
  App.safeImgUrl = function (v) {
    var u = String(v == null ? '' : v).trim();
    if (/^https:\/\/[^\s"'<>]+$/i.test(u)) return u;
    if (/^data:image\/(png|jpe?g|webp|gif|avif|bmp);/i.test(u)) return u;
    return '';
  };

  // Map links are built only from validated numeric coordinates.
  App.safeMapUrl = function (lat, lng) {
    if (lat == null || lng == null || lat === '' || lng === '' ||
        typeof lat === 'boolean' || typeof lng === 'boolean') return null;
    var la = Number(lat), ln = Number(lng);
    if (!isFinite(la) || !isFinite(ln)) return null;
    if (la < -90 || la > 90 || ln < -180 || ln > 180) return null;
    return 'https://maps.google.com/?q=' + la + ',' + ln;
  };

  App.fmtKD = function (n) {
    var v = Number(n);
    if (!isFinite(v)) v = 0;
    return v.toFixed(3) + ' KD';
  };

  // Same rule as the website: the shop stores only the ORIGINAL price, and the
  // percentage is derived from the two numbers so they can never disagree.
  App.discountOf = function (p) {
    if (!p) return null;
    var now = Number(p.price);
    var was = Number(p.wasPrice);
    if (!isFinite(now) || !isFinite(was) || now <= 0 || was <= now) return null;
    var pct = Math.round((1 - now / was) * 100);
    if (pct < 1) return null;
    return { was: was, now: now, pct: pct };
  };

  App.pad = function (n) { return n < 10 ? '0' + n : '' + n; };

  App.todayKey = function () {
    try {
      var d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kuwait' }));
      return d.getFullYear() + '-' + App.pad(d.getMonth() + 1) + '-' + App.pad(d.getDate());
    } catch (e) {
      var x = new Date();
      return x.getFullYear() + '-' + App.pad(x.getMonth() + 1) + '-' + App.pad(x.getDate());
    }
  };

  App.fmtDate = function (ts) {
    if (!ts) return '—';
    try {
      return new Date(ts).toLocaleString('en-GB', {
        timeZone: 'Asia/Kuwait',
        day: '2-digit', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
      });
    } catch (e) { return new Date(ts).toLocaleString(); }
  };

  var toastTimer;
  App.toast = function (msg, kind) {
    var t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast on' + (kind ? ' ' + kind : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast'; }, 3000);
  };

  App.loadScript = function (src, cb) {
    var s = document.createElement('script');
    s.src = src;
    s.async = true;
    if (cb) {
      s.onload = function () { cb(null); };
      s.onerror = function () { cb(new Error('load failed: ' + src)); };
    }
    document.head.appendChild(s);
    return s;
  };

  App.on = function (key, fn) {
    if (!App.hubs[key]) App.hubs[key] = [];
    App.hubs[key].push(fn);
    if (key === 'auth') {
      if (App.user) fn(App.user);
    } else {
      fn(App.state[key]);
    }
  };

  function fire(key, arg) {
    var list = App.hubs[key] || [];
    for (var i = 0; i < list.length; i++) {
      try { list[i](arg); } catch (e) { console.error(e); }
    }
  }
  App.fire = fire;

  App.onAuth = function (fn) { App.on('auth', fn); };

  App.catList = function (includeInactive) {
    var c = App.state.categories || {};
    var arr = [];
    for (var id in c) {
      var o = c[id] || {};
      o.id = id;
      if (!includeInactive && o.active === false) continue;
      arr.push(o);
    }
    arr.sort(function (a, b) {
      return (typeof a.order === 'number' ? a.order : 9999) - (typeof b.order === 'number' ? b.order : 9999);
    });
    return arr;
  };

  App.prodList = function () {
    var p = App.state.products || {};
    var arr = [];
    for (var id in p) {
      var o = p[id] || {};
      o.id = id;
      arr.push(o);
    }
    arr.sort(function (a, b) {
      var ao = typeof a.order === 'number' ? a.order : 0;
      var bo = typeof b.order === 'number' ? b.order : 0;
      if (ao !== bo) return ao - bo;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    return arr;
  };

  function fitImg(url, w) {
    if (!url || url.indexOf('/upload/') === -1) return url || '';
    return url.replace('/upload/', '/upload/w_' + w + ',q_auto,f_auto/');
  }
  App.fitImg = fitImg;

  App.mediaThumb = function (m, w) {
    if (!m) return '';
    if (typeof m === 'string') return App.safeImgUrl(fitImg(m, w || 400));
    if (m.type === 'video') {
      if (m.thumb) return App.safeImgUrl(fitImg(m.thumb, w || 400));
      if (m.url && m.url.indexOf('/upload/') > -1) {
        return App.safeImgUrl(m.url.replace('/upload/', '/upload/so_0,f_jpg,q_auto,w_' + (w || 400) + '/'));
      }
      return '';
    }
    return App.safeImgUrl(fitImg(m.url, w || 400));
  };

  App.firstMedia = function (p) {
    return (p && p.media && p.media.length) ? p.media[0] : null;
  };

  /* ------------------------------------------------------------------ *
   * Icons — emoji text, an Iconify "prefix:name" code, or an uploaded URL.
   * ------------------------------------------------------------------ */
  App.iconKind = function (v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return 'none';
    if (/^(https:|data:image\/(png|jpe?g|webp|gif|avif|bmp);|assets\/|\/)/i.test(s)) return 'url';
    if (/^[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9-]+$/i.test(s)) return 'iconify';
    return 'emoji';
  };

  App.iconSrc = function (v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    if (/^(https:|data:image\/(png|jpe?g|webp|gif|avif|bmp);|assets\/|\/)/i.test(s)) return s;
    var i = s.indexOf(':');
    if (i < 1) return '';
    var prefix = s.slice(0, i).toLowerCase();
    var name = s.slice(i + 1).toLowerCase();
    return 'https://api.iconify.design/' + prefix + '/' + name + '.svg?color=%23111827';
  };

  App.iconHTML = function (v, cls) {
    var k = App.iconKind(v);
    cls = cls ? ' ' + cls : '';
    if (k === 'none') return '<span class="ico ico-emoji' + cls + '" aria-hidden="true">🛍️</span>';
    if (k === 'url') {
      return '<span class="ico ico-box' + cls + '"><img class="ico-img" src="' + App.esc(App.iconSrc(v)) + '" alt="" loading="lazy"></span>';
    }
    if (k === 'iconify') {
      return '<span class="ico ico-box' + cls + '"><img class="ico-img" src="' + App.esc(App.iconSrc(v)) + '" alt="" loading="lazy"></span>';
    }
    return '<span class="ico ico-emoji' + cls + '" aria-hidden="true">' + App.esc(v) + '</span>';
  };


  function readDataURL(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result || '')); };
      fr.onerror = function () { reject(new Error('Cannot read file')); };
      fr.readAsDataURL(file);
    });
  }

  function compressImage(file, maxEdge, quality) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth || 1;
          var h = img.naturalHeight || 1;
          var scale = Math.min(1, maxEdge / Math.max(w, h));
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(w * scale));
          c.height = Math.max(1, Math.round(h * scale));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          URL.revokeObjectURL(url);
          var t = 'image/jpeg';
          try {
            if (c.toDataURL('image/webp').indexOf('data:image/webp') === 0) t = 'image/webp';
          } catch (e1) {}
          resolve(c.toDataURL(t, quality));
        } catch (e) { reject(new Error('Cannot process image')); }
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('Cannot read image file'));
      };
      img.src = url;
    });
  }

  function videoPoster(file) {
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(file);
      var v = document.createElement('video');
      var done = false;
      var out = '';
      function finish() {
        if (done) return;
        done = true;
        try { URL.revokeObjectURL(url); } catch (e) {}
        resolve(out);
      }
      v.preload = 'metadata';
      v.muted = true;
      v.playsInline = true;
      v.onloadeddata = function () { try { v.currentTime = 0.1; } catch (e) { finish(); } };
      v.onseeked = function () {
        try {
          var w = v.videoWidth || 480;
          var h = v.videoHeight || 480;
          var scale = Math.min(1, 480 / Math.max(w, h));
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(w * scale));
          c.height = Math.max(1, Math.round(h * scale));
          c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
          out = c.toDataURL('image/webp', 0.72) || '';
        } catch (e) {}
        finish();
      };
      v.onerror = function () { finish(); };
      setTimeout(finish, 7000);
      v.src = url;
    });
  }

  App.makeVariant = function (dataUrl, maxEdge, quality) {
    return new Promise(function (resolve) {
      if (!dataUrl) { resolve(''); return; }
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth || 1;
          var h = img.naturalHeight || 1;
          var scale = Math.min(1, maxEdge / Math.max(w, h));
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(w * scale));
          c.height = Math.max(1, Math.round(h * scale));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          var t = 'image/jpeg';
          try {
            if (c.toDataURL('image/webp').indexOf('data:image/webp') === 0) t = 'image/webp';
          } catch (e1) {}
          resolve(c.toDataURL(t, quality));
        } catch (e) { resolve(''); }
      };
      img.onerror = function () { resolve(''); };
      img.src = dataUrl;
    });
  };

  // No Storage bucket: big videos are split into chunks under `media/{id}`.
  App.VIDEO_MAX_BYTES = 20 * 1024 * 1024;
  App.VIDEO_CHUNK_LEN = 4000000;

  App.videoHead = function (format, data) {
    var i = data ? data.indexOf(',') : -1;
    if (i > -1) return data.slice(0, i + 1);
    return 'data:video/' + String(format || 'mp4').toLowerCase().replace(/[^a-z0-9]+/g, '') + ';base64,';
  };

  App.splitB64 = function (data) {
    var i = data.indexOf(',');
    var body = i > -1 ? data.slice(i + 1) : data;
    var parts = [];
    for (var p = 0; p < body.length; p += App.VIDEO_CHUNK_LEN) parts.push(body.slice(p, p + App.VIDEO_CHUNK_LEN));
    return parts;
  };

  App.hydrateMedia = function (raw) {
    if (!raw) return [];
    var keys = [];
    if (Array.isArray(raw)) {
      for (var a = 0; a < raw.length; a++) keys.push(String(a));
    } else {
      keys = Object.keys(raw);
    }
    keys.sort(function (x, y) {
      var nx = parseInt(String(x).replace(/\D/g, ''), 10) || 0;
      var ny = parseInt(String(y).replace(/\D/g, ''), 10) || 0;
      return nx - ny;
    });
    var out = [];
    keys.forEach(function (k) {
      var m = raw[k];
      if (!m || typeof m !== 'object') return;
      if (m.chunked && m.ch && typeof m.ch === 'object') {
        var cn = Object.keys(m.ch).sort(function (x, y) { return (Number(x) || 0) - (Number(y) || 0); });
        if (!cn.length) return;
        var copy = {};
        for (var kk in m) if (kk !== 'ch' && kk !== '_b64') copy[kk] = m[kk];
        var body = '';
        for (var n = 0; n < cn.length; n++) body += m.ch[cn[n]];
        copy.url = (m.head || m.mime || App.videoHead(m.format, '')) + body;
        copy.chunked = true;
        copy.ch = m.ch;
        out.push(copy);
        return;
      }
      if (m.url || m.thumb) out.push(m);
    });
    return out;
  };

  App.cloudUpload = function (file, onProgress) {
    return new Promise(function (resolve, reject) {
      try {
        if (!file || !file.size) { reject(new Error('No file selected')); return; }
        var isVideo = /^video\//.test(file.type || '');
        if (!isVideo && !/^image\//.test(file.type || '')) {
          reject(new Error('Only images (JPG/PNG/WEBP) and videos (MP4/WEBM) are allowed'));
          return;
        }
        if (onProgress) onProgress(15);
        if (isVideo) {
          if (file.size > App.VIDEO_MAX_BYTES) {
            reject(new Error('Video too large (max 20 MB) — trim it or upload a photo'));
            return;
          }
          videoPoster(file).then(function (poster) {
            if (onProgress) onProgress(60);
            return readDataURL(file).then(function (data) {
              if (onProgress) onProgress(100);
              var out = {
                type: 'video',
                url: data,
                thumb: poster,
                publicId: '',
                cloud: 'inline',
                format: String(file.name || '').split('.').pop() || 'mp4',
                bytes: file.size
              };
              if (data.length > App.VIDEO_CHUNK_LEN) {
                out.chunked = true;
                out._b64 = data;
                out.head = App.videoHead(out.format, data);
              }
              resolve(out);
            });
          }).catch(function (e) { reject(e); });
        } else {
          compressImage(file, 1400, 0.82).then(function (data) {
            if (onProgress) onProgress(100);
            resolve({
              type: 'image',
              url: data,
              publicId: '',
              cloud: 'inline',
              format: data.indexOf('data:image/webp') === 0 ? 'webp' : 'jpeg',
              bytes: Math.round(data.length * 0.75)
            });
          }).catch(function (e) { reject(e); });
        }
      } catch (e) { reject(e); }
    });
  };

  App.buildWaMessage = function (o, cfg) {
    var lines = [];
    lines.push('*New Order* — ' + cfg.shopName);
    lines.push('Order: #' + String(o.id || '').slice(-8).toUpperCase());
    lines.push('');
    lines.push('*Items:*');
    (o.items || []).forEach(function (it, i) {
      lines.push((i + 1) + '. ' + it.name + ' x' + it.qty + ' — ' + App.fmtKD(Number(it.price) * Number(it.qty)));
    });
    lines.push('');
    lines.push('Subtotal: ' + App.fmtKD(o.subtotal));
    lines.push('Delivery (' + (o.distanceKm != null ? Number(o.distanceKm).toFixed(1) + ' km' : 'flat') + '): ' + App.fmtKD(o.deliveryFee));
    lines.push('*Total: ' + App.fmtKD(o.total) + '*');
    lines.push('Payment: ' + (o.paymentMethod === 'wamd' ? 'WAMD (prepaid)' : 'Cash on Delivery'));
    lines.push('');
    lines.push('*Customer:* ' + o.customer.name);
    lines.push('Phone: ' + o.customer.phone);
    lines.push('Location: ' + (o.customer.address || 'not specified'));
    var map1 = App.safeMapUrl(o.customer.lat, o.customer.lng);
    if (map1) lines.push('Map: ' + map1);
    if (o.paymentScreenshot) {
      lines.push('Payment screenshot uploaded — open the order in the admin panel.');
    }
    return lines.join('\n');
  };

  // WhatsApp number normalize: 00965… / +965… / 965… / 0XXXXXXXX (Kuwait
  // local with trunk 0) / XXXXXXXX (8-digit local) — sab ek hi 965… banein.
  // Pehle 00965 wala number 9650965… ban jata tha aur chat khulti hi nahi thi.
  App.waNum = function (num) {
    var n = String(num || '').replace(/[^0-9]/g, '');
    if (!n) return '';
    if (n.indexOf('00') === 0) n = n.slice(2); // international prefix
    if (n.length === 8) n = '965' + n;
    else if (n.length === 9 && n[0] === '0') n = '965' + n.slice(1);
    else if (n.length === 12 && n.indexOf('9650') === 0) n = '965' + n.slice(4);
    return n;
  };

  App.waLink = function (num, text) {
    var n = App.waNum(num);
    if (!n) return null;
    var msg = encodeURIComponent(text || '');
    // Phones: custom scheme opens the installed app instantly. wa.me shows a
    // web "Open app" interstitial in Chrome even when WhatsApp is installed.
    var ua = navigator.userAgent || '';
    if (/android|iphone|ipad|ipod/i.test(ua)) return 'whatsapp://send?phone=' + n + '&text=' + msg;
    return 'https://wa.me/' + n + '?text=' + msg;
  };

  // Full-screen photo viewer — profile pictures and payment screenshots open
  // at their real size instead of the tiny thumbnail.
  var imgView = null;
  App.viewImage = function (src, alt) {
    src = App.safeImgUrl(src);
    if (!src) { App.toast('No photo to show', 'err'); return; }
    if (!imgView) {
      imgView = document.createElement('div');
      imgView.className = 'img-view';
      imgView.setAttribute('role', 'dialog');
      imgView.setAttribute('aria-label', 'Photo viewer');
      imgView.innerHTML = '<img alt="" referrerpolicy="no-referrer"><button type="button" class="img-view-x" aria-label="Close photo">&#10005;</button>';
      imgView.addEventListener('click', function () { imgView.classList.remove('on'); });
      document.body.appendChild(imgView);
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && imgView.classList.contains('on')) imgView.classList.remove('on');
      });
    }
    var img = imgView.querySelector('img');
    img.src = src;
    img.alt = alt || 'Photo';
    imgView.classList.add('on');
  };

  // Same receipt the website sends, so a forwarded order reads identically.
  App.buildWaMessage = function (o, cfg) {
    cfg = cfg || {};
    var c = o.customer || {};
    var L = [];
    var rule = '─────────────────';
    L.push('*' + (cfg.shopName || 'New Order') + '*');
    L.push('Order: #' + String(o.id || '').slice(-8).toUpperCase());
    L.push(rule);
    L.push('*Items*');
    (o.items || []).forEach(function (it, i) {
      L.push((i + 1) + '. ' + it.name);
      L.push('   ' + Number(it.qty || 1) + ' × ' + App.fmtKD(Number(it.price) || 0) +
        ' = ' + App.fmtKD(Number(it.price) * Number(it.qty)));
    });
    L.push(rule);
    L.push('Subtotal: ' + App.fmtKD(o.subtotal));
    L.push('Delivery' + (o.distanceKm != null ? ' (' + Number(o.distanceKm).toFixed(1) + ' km)' : '') +
      ': ' + App.fmtKD(o.deliveryFee));
    L.push('*Total: ' + App.fmtKD(o.total) + '*');
    L.push('');
    L.push('*Customer*');
    L.push('Name: ' + (c.name || '—'));
    L.push('Phone: ' + (c.phone || '—'));
    L.push('Address: ' + (c.address || 'not specified'));
    var mapUrl = App.safeMapUrl(c.lat, c.lng);
    if (mapUrl) L.push('Map: ' + mapUrl);
    L.push('');
    L.push('Payment: ' + (o.paymentMethod === 'wamd' ? 'WAMD (prepaid)' : 'Cash on Delivery'));
    if (o.paymentScreenshot) {
      L.push('Screenshot: uploaded — open the order in the admin panel.');
    }
    L.push(rule);
    L.push('Sent from ' + (cfg.shopName || 'the shop') + ' admin panel');
    return L.join('\n');
  };

  App.orderStatus = function (o) {
    var s = (o && o.status) ? String(o.status) : '';
    if (!s || s === 'pending' || s === 'awaiting') return 'new';
    return s;
  };

  // Every admin action is stamped with date + who did it so the panel has a
  // real audit trail. Fire-and-forget: a failed log never blocks the action.
  App.logAction = function (action, detail) {
    if (!App.DB || !App.user) return;
    try {
      App.DB.ref('adminLogs').push({
        at: firebase.database.ServerValue.TIMESTAMP,
        actor: App.user.email || 'unknown',
        action: String(action || ''),
        detail: String(detail || '')
      });
    } catch (e) {}
  };

  function bottomNavHTML() {
    return '' +
      '<nav class="bnav" id="bottomNav">' +
        '<a data-nav="dashboard" href="index.html"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>Home</span></a>' +
        '<a data-nav="orders" href="orders.html"><svg viewBox="0 0 24 24"><path d="M6 2h12v20l-3-2-3 2-3-2-3 2z"/><path d="M9 7h6M9 11h6M9 15h4"/></svg><span>Orders</span><span class="pill hide" id="navOrdersB">0</span></a>' +
        '<a data-nav="users" href="users.html"><svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.4"/><path d="M2.9 19.5a6.1 6.1 0 0 1 12.2 0"/><path d="M16.4 5.2a3.4 3.4 0 0 1 0 6.6M17.6 14.2a6.1 6.1 0 0 1 3.5 5.3"/></svg><span>Users</span><span class="pill hide" id="navUsersB">0</span></a>' +
        '<a data-nav="reports" href="reports.html"><svg viewBox="0 0 24 24"><path d="M4 19V5M4 19h17"/><path d="M8 16v-4M12 16V8M16 16v-6M20 16V3"/></svg><span>Reports</span></a>' +
        '<a data-nav="customer-reports" href="customer-reports.html"><span>📝</span><span>Issues</span></a>' +
        '<a data-nav="admin-logs" href="logs.html"><span>📜</span><span>Logs</span></a>' +
        '<a data-nav="products-all" href="products.html"><svg viewBox="0 0 24 24"><path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M3 7l9 4 9-4M12 11v10"/></svg><span>Products</span></a>' +
        '<a data-nav="categories" href="categories.html"><svg viewBox="0 0 24 24"><path d="M20.6 13.4L12 4.8V2H4a2 2 0 0 0-2 2v8h2.8l8.6 8.6a2 2 0 0 0 2.8 0l4.4-4.4a2 2 0 0 0 0-2.8z"/><circle cx="7" cy="7" r="1.5"/></svg><span>Categories</span></a>' +
        '<a data-nav="settings" href="settings.html"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.98 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.88 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.98a1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.88.34H9a1.7 1.7 0 0 0 1-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.88V9c.24.63.85 1.05 1.53 1.06H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1.34z"/></svg><span>Settings</span></a>' +
      '</nav>';
  }

  function sideHTML() {
    return '' +
      '<div class="side-head">' +
        '<img src="assets/shop-logo.webp" alt="">' +
        '<div><b id="sdName">Sit Cover</b><small>Admin Panel</small></div>' +
      '</div>' +
      '<nav>' +
        '<a class="nav-i" data-nav="dashboard" href="index.html"><span class="ic">📊</span> Dashboard</a>' +
        '<a class="nav-i" data-nav="orders" href="orders.html"><span class="ic">🧾</span> Orders <span class="pill hide" id="navOrders">0</span></a>' +
        '<a class="nav-i" data-nav="users" href="users.html"><span class="ic">👥</span> Users <span class="pill hide" id="navUsers">0</span></a>' +
        '<a class="nav-i" data-nav="reports" href="reports.html"><span class="ic">📈</span> Reports</a>' +
        '<a class="nav-i" data-nav="customer-reports" href="customer-reports.html"><span class="ic">📝</span> Customer Reports</a>' +
        '<a class="nav-i" data-nav="admin-logs" href="logs.html"><span class="ic">📜</span> Admin Log</a>' +
        '<a class="nav-i" data-nav="categories" href="categories.html"><span class="ic">🗂️</span> Categories</a>' +
        '<div class="nav-label">Products</div>' +
        '<a class="nav-i" data-nav="products-all" href="products.html"><span class="ic">📦</span> All Products</a>' +
        '<div id="navCats"></div>' +
        '<a class="nav-i" data-nav="settings" href="settings.html"><span class="ic">⚙️</span> Settings</a>' +
        '<button class="logout" id="logoutBtn"><span class="ic">🚪</span> Log out</button>' +
      '</nav>';
  }

  function topHTML() {
    return '' +
      '<button id="mMenu" aria-label="Menu">☰</button>' +
      '<h1 id="topTitle">Dashboard</h1>' +
      '<div class="top-r">' +
        '<span class="live"><i></i> Live</span>' +
        '<span class="adm-email" id="admEmail"></span>' +
      '</div>';
  }

  // Avatar URLs can disappear or be blocked — fall back to a letter tile.
  var imgFallbackBound = false;
  function bindImgFallback() {
    if (imgFallbackBound) return;
    imgFallbackBound = true;
    document.addEventListener('error', function (e) {
      var img = e.target;
      if (!img || img.tagName !== 'IMG' || !img.hasAttribute('data-fb')) return;
      if (!img.parentNode) return;
      var span = document.createElement('span');
      span.className = (img.className || '') + ' img-fb';
      span.setAttribute('aria-hidden', 'true');
      span.textContent = img.getAttribute('data-fb') || '?';
      img.parentNode.replaceChild(span, img);
    }, true);
  }

  function pageTitle(t) {
    var t1 = $('#topTitle');
    if (t1) t1.textContent = t;
    document.title = t + ' — Sit Cover Admin';
  }
  App.pageTitle = pageTitle;

  var NAV_TITLE = {
    dashboard: 'Dashboard',
    orders: 'Orders',
    users: 'Users',
    reports: 'Reports',
    'customer-reports': 'Customer Reports',
    'admin-logs': 'Admin Log',
    categories: 'Categories',
    settings: 'Settings',
    'products-all': 'Products'
  };

  function navTitle() {
    var nav = document.body.getAttribute('data-nav') || '';
    if (NAV_TITLE[nav]) return NAV_TITLE[nav];
    if (nav.indexOf('products-') === 0) return 'Products';
    return 'Dashboard';
  }
  App.navTitle = navTitle;

  function markActive() {
    var nav = document.body.getAttribute('data-nav') || '';
    $$('.nav-i, .bnav a').forEach(function (a) {
      a.classList.toggle('on', a.getAttribute('data-nav') === nav);
    });
  }
  App.markActive = markActive;

  function renderNavCats() {
    var box = $('#navCats');
    if (!box) return;
    var cats = App.catList(true);
    box.innerHTML = cats.map(function (c) {
      return '<a class="nav-i nav-sub" data-nav="products-' + App.esc(c.id) + '" href="products.html?cat=' + encodeURIComponent(c.id) + '">' +
        '<span class="ic">' + (c.icon ? App.iconHTML(c.icon) : '📁') + '</span> ' + App.esc(c.name) + '</a>';
    }).join('');
    markActive();
  }

  // ---- "Unseen only" nav badges ------------------------------------------
  // A red pill used to mean "N orders exist" / "N users exist", which never
  // cleared no matter how many times the page was opened. It now means
  // "N things you have not opened yet" — the timestamp is written the moment
  // the matching page loads, so the badge empties itself.
  var navData = { newOrders: [], users: [] };

  function readTs(k) {
    try { return Number(localStorage.getItem(k)) || 0; } catch (e) { return 0; }
  }
  function writeTs(k, v) {
    try { localStorage.setItem(k, String(v)); } catch (e) {}
  }

  function paintNavBadges() {
    var seenO = readTs('admSeenOrders');
    var o = navData.newOrders.filter(function (t) { return t > seenO; }).length;
    [$('#navOrdersB'), $('#navOrders')].forEach(function (p) {
      if (!p) return;
      p.textContent = o;
      p.classList.toggle('hide', o === 0);
      p.title = o ? o + ' new order' + (o === 1 ? '' : 's') + ' you have not opened yet' : 'No unseen orders';
    });

    var seenU = readTs('admSeenUsers');
    var u = navData.users.filter(function (t) { return t > seenU; }).length;
    [$('#navUsersB'), $('#navUsers')].forEach(function (q) {
      if (!q) return;
      q.textContent = u;
      q.classList.toggle('hide', u === 0);
      q.title = u ? u + ' sign-in' + (u === 1 ? '' : 's') + ' you have not opened yet' : 'No unseen sign-ins';
    });
  }
  App.paintNavBadges = paintNavBadges;

  App.markOrdersSeen = function () { writeTs('admSeenOrders', Date.now()); paintNavBadges(); };
  App.markUsersSeen = function () { writeTs('admSeenUsers', Date.now()); paintNavBadges(); };

  function initShell() {
    var side = $('#adminSide');
    if (side) {
      side.innerHTML = sideHTML();
      document.body.insertAdjacentHTML('beforeend', bottomNavHTML());
    }
    var top = $('#adminTop');
    if (top) top.innerHTML = topHTML();

    bindImgFallback();
    markActive();
    if (side) pageTitle(navTitle());
    paintNavBadges();

    var mm = $('#mMenu');
    if (mm) mm.addEventListener('click', function () {
      $('#adminSide').classList.add('on');
      var sc = $('#scrim');
      if (sc) sc.classList.add('on');
    });
    var sc = $('#scrim');
    if (sc) sc.addEventListener('click', function () {
      $('#adminSide').classList.remove('on');
      sc.classList.remove('on');
    });

    var lo = $('#logoutBtn');
    if (lo) lo.addEventListener('click', function () {
      try { App.logAction('logout', 'Signed out of admin panel'); } catch (e) {}
      try { sessionStorage.removeItem('admLogged'); } catch (e) {}
      lo.disabled = true;
      var signOutP;
      try {
        signOutP = firebase.auth().signOut();
      } catch (e) {
        lo.disabled = false;
        App.toast('Logout nahi hua: ' + (e && e.message ? e.message : 'dobara try karo'), 'err');
        return;
      }
      signOutP.then(function () {
        location.href = 'login.html';
      }).catch(function (e) {
        // Sign-out fail ho to login page par mat bhejo — session abhi zinda
        // hai, wahan se panel wapas khul jayega (loop). Error dikhao.
        lo.disabled = false;
        App.toast('Logout nahi hua: ' + (e && e.message ? e.message : 'internet check karke dobara try karo'), 'err');
      });
    });

    var t0 = Date.now();
    function hidePre() {
      var wait = Math.max(0, 550 - (Date.now() - t0));
      setTimeout(function () {
        var p = $('#preloader');
        if (p) p.classList.add('off');
      }, wait);
    }
    if (document.readyState === 'complete') hidePre();
    else window.addEventListener('load', hidePre);
    setTimeout(function () {
      var p = $('#preloader');
      if (p) p.classList.add('off');
    }, 700);
  }

  function onLogin() {
    return /\/login(\.html)?\/?$/.test(location.pathname);
  }

  // Redirect loop guard: purana cached JS ya session ki gadbad page ko
  // login <-> dashboard ghuma sakti hai (loading loop). 15 second mein
  // 4 se zyada auth redirect ho jayen to ruk jao aur saaf error dikhao,
  // taake page hamesha ke liye loading par na atke.
  function safeRedirect(url) {
    try {
      var now = Date.now();
      var rec = JSON.parse(sessionStorage.getItem('admRedirects') || 'null') || { n: 0, t: now };
      if (now - rec.t > 15000) rec = { n: 0, t: now };
      rec.n += 1;
      sessionStorage.setItem('admRedirects', JSON.stringify(rec));
      if (rec.n > 4) {
        var pre = $('#preloader');
        if (pre) pre.classList.add('off');
        showBootErr('Page baar baar redirect ho raha tha, is liye rok diya gaya hai. ' +
          'Browser cache clear karke ya dusre browser mein kholo, phir login karo.', true);
        return;
      }
    } catch (e) {}
    location.replace(url);
  }
  function clearRedirectGuard() {
    try { sessionStorage.removeItem('admRedirects'); } catch (e) {}
  }

  function connectDB() {
    var DB = firebase.database();
    App.DB = DB;
    App.AUTH = firebase.auth();

    DB.ref('.info/connected').on('value', function (s) {
      App.connected = s.val() === true;
    });

    var claimCheckingUid = null;
    var accessDenied = false;

    function showAccessDenied() {
      accessDenied = true;
      App.user = null;
      var old = document.getElementById('accessDenied');
      if (old) old.remove();
      var box = document.createElement('div');
      box.id = 'accessDenied';
      box.className = 'access-denied';
      box.setAttribute('role', 'alertdialog');
      box.innerHTML = '<div class="access-denied-card">' +
        '<div class="access-denied-ic">🔒</div>' +
        '<h2>Access denied</h2>' +
        '<p>Is account par admin permission (admin claim) nahi hai, is liye panel nahi khulega. ' +
        'Aap ko sign out kar diya gaya hai.</p>' +
        '<a class="btn btn-pri" href="login.html">Login page par jao</a></div>';
      document.body.appendChild(box);
      var pre = $('#preloader');
      if (pre) pre.classList.add('off');
    }

    function withTimeout(promise, ms) {
      return Promise.race([
        promise,
        new Promise(function (_, reject) {
          setTimeout(function () { reject(new Error('timeout')); }, ms);
        })
      ]);
    }

    function claimDenied() {
      accessDenied = true;
      App.user = null;
      clearRedirectGuard();
      if (onLogin()) {
        // Login page par full-screen overlay form ko band kar deta tha.
        // Yahan sirf error dikhao, sahi account se dobara login ho sakay.
        var lg = document.getElementById('lgErr');
        if (lg) {
          lg.textContent = 'Is account par admin permission (admin claim) nahi hai. Sahi admin account se login karo.';
          lg.classList.add('on');
        } else {
          showBootErr('Is account par admin permission (admin claim) nahi hai.', false);
        }
        var pre = $('#preloader');
        if (pre) pre.classList.add('off');
        var btn = document.getElementById('lgBtn');
        if (btn) { btn.disabled = false; btn.textContent = 'Log in'; }
      } else {
        showAccessDenied();
      }
      App.AUTH.signOut().catch(function () {});
    }

    App.AUTH.onAuthStateChanged(function (user) {
      if (user) {
        if (claimCheckingUid === user.uid && App.user) return;
        claimCheckingUid = user.uid;
        // Admin pehchan sirf custom claim hai: admin === true. Claim na ho
        // to data listeners lagte hi nahi, access denied dikhta hai aur
        // signOut ho jata hai. Force-refresh taake console mein naya set
        // kiya gaya claim agli login par foran mile — lekin refresh hang
        // ho jaye to cached token se check karo, warna page loading par
        // atka rehta tha. Network fail par signOut mat karo: session
        // todne se login loop banta hai, sirf retry error dikhao.
        var checkingUid = user.uid;
        withTimeout(user.getIdTokenResult(true), 6000).catch(function () {
          return withTimeout(user.getIdTokenResult(), 4000);
        }).then(function (res) {
          // Session badal gaya ho to purana token result ignore karo.
          if (!App.AUTH.currentUser || App.AUTH.currentUser.uid !== checkingUid) return;
          var claims = (res && res.claims) || {};
          if (claims.admin !== true) { claimDenied(); return; }
          accessDenied = false;
          App.user = user;
          var em = $('#admEmail');
          if (em) em.textContent = user.email || '';
          if (!App.authFlushed) {
            App.authFlushed = true;
            attachData();
          }
          // First paint of this session = a login. Log it once per session so
          // refreshing the page does not spam the audit trail.
          try {
            if (!sessionStorage.getItem('admLogged')) {
              sessionStorage.setItem('admLogged', '1');
              App.logAction('login', 'Signed in to admin panel');
            }
          } catch (e) {}
          fire('auth', user);
          if (onLogin()) safeRedirect('index.html');
          else clearRedirectGuard();
        }).catch(function (err) {
          console.warn('admin claim check failed', err);
          claimCheckingUid = null;
          var pre = $('#preloader');
          if (pre) pre.classList.add('off');
          showBootErr('Admin permission check nahi ho saka — internet slow ya band lagta hai. ' +
            'Session band nahi kiya gaya, Retry dabao.', true);
        });
      } else {
        App.user = null;
        claimCheckingUid = null;
        if (onLogin()) clearRedirectGuard();
        else if (!accessDenied) safeRedirect('login.html');
      }
    });

    if (onLogin()) {
      DB.ref('config').on('value', function (s) {
        App.state.config = s.val() || null;
        App.loaded.config = true;
        fire('config', App.state.config);
      });
    }
  }

  function attachData() {
    var DB = App.DB;
    function onErr(name) {
      return function (e) {
        console.warn(name, e);
        App.loaded[name] = true;
        fire(name, App.state[name]);
        if (App.toast) App.toast(name + ' load nahi hua — permission ya internet check karo.', 'err');
      };
    }

    DB.ref('config').on('value', function (s) {
      App.state.config = s.val() || null;
      App.loaded.config = true;
      var sd = $('#sdName');
      if (sd && App.state.config && App.state.config.shopName) sd.textContent = App.state.config.shopName;
      fire('config', App.state.config);
    }, onErr('config'));

    DB.ref('categories').on('value', function (s) {
      App.state.categories = s.val() || {};
      App.loaded.categories = true;
      renderNavCats();
      fire('categories', App.state.categories);
    }, onErr('categories'));

    DB.ref('products').on('value', function (s) {
      App.state.products = s.val() || {};
      App.loaded.products = true;
      fire('products', App.state.products);
    }, onErr('products'));

    // Nav badges are "unseen only": a badge clears itself the moment you open
    // the matching page, so a red pill never sits there forever.
    // 'new' ke saath purane pending/awaiting status bhi new hi hain
    // (App.orderStatus unhen 'new' banata hai) — badge teeno gine, id se
    // dedupe karke taake ek order do dafa na gina jaye.
    var badgeByStatus = {};
    ['new', 'pending', 'awaiting'].forEach(function (st) {
      DB.ref('orders').orderByChild('status').equalTo(st).on('value', function (s) {
        var byId = {};
        s.forEach(function (ch) {
          var v = ch.val() || {};
          byId[ch.key] = Number(v.createdAt) || 0;
        });
        badgeByStatus[st] = byId;
        var merged = {};
        Object.keys(badgeByStatus).forEach(function (k) {
          Object.keys(badgeByStatus[k]).forEach(function (id) { merged[id] = badgeByStatus[k][id]; });
        });
        navData.newOrders = Object.keys(merged).map(function (id) { return merged[id]; });
        paintNavBadges();
      }, function (e) { console.warn('orders badge', e); });
    });

    // Registered website users (Google sign-ins) — badge counts sign-ins that
    // happened after the last time the Users page was opened.
    DB.ref('stats/users').on('value', function (s) {
      var ts = [];
      s.forEach(function (ch) {
        var v = ch.val() || {};
        ts.push(Number(v.lastLoginAt) || Number(v.createdAt) || 0);
      });
      navData.users = ts;
      paintNavBadges();
    }, function (e) { console.warn('users badge', e); });
  }

  var FB_BASES = [
    'https://www.gstatic.com/firebasejs/10.12.5',
    'https://cdn.jsdelivr.net/npm/firebase@10.12.5',
    'https://unpkg.com/firebase@10.12.5',
    'https://cdnjs.cloudflare.com/ajax/libs/firebase/10.12.5'
  ];

  function loadFbFile(file, cb) {
    var i = 0;
    (function next() {
      if (i >= FB_BASES.length) { cb(new Error('all CDNs failed: ' + file)); return; }
      var done = false;
      // CDN jawab hi na de (hang) to 7 second baad agla CDN try karo,
      // warna login page hamesha "connecting" par atka rehta tha.
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        next();
      }, 7000);
      App.loadScript(FB_BASES[i++] + '/' + file, function (err) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (err) next(); else cb(null);
      });
    })();
  }

  function loadFirebase() {
    if (App.fbTried) return;
    App.fbTried = true;

    var cfg = (window.APP_CONFIG && APP_CONFIG.firebase) || {};
    if (!cfg.apiKey || !cfg.databaseURL) {
      showBootErr('Configuration missing — js/config.js was not filled. Rebuild with secrets.', true);
      return;
    }

    loadFbFile('firebase-app-compat.js', function (e1) {
      if (e1) { showBootErr('Cannot load Firebase — check your internet or ad-blocker.', true); return; }
      loadFbFile('firebase-database-compat.js', function (e2) {
        if (e2) { showBootErr('Cannot load Firebase database module.', true); return; }
        loadFbFile('firebase-auth-compat.js', function (e3) {
          if (e3) { showBootErr('Cannot load Firebase auth module.', true); return; }
          try {
            firebase.initializeApp(cfg);
            connectDB();
            setTimeout(function () {
              if (!App.connected) showBootErr('Live connection is slow — data may not have loaded.', true);
            }, 8000);
          } catch (err) {
            showBootErr('Firebase init error: ' + err.message, true);
          }
        });
      });
    });
  }

  function showBootErr(msg, retry) {
    var b = $('#bootErr');
    if (b) {
      b.style.display = 'block';
      b.innerHTML = msg + (retry ? ' <button type="button" class="boot-retry" id="bootRetry">Retry</button>' : '');
      if (retry) {
        var rb = $('#bootRetry');
        if (rb) rb.addEventListener('click', function () { location.reload(); });
      }
    }
    var p = $('#preloader');
    if (p) p.classList.add('off');
  }

  App.boot = function () {
    initShell();
    loadFirebase();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', App.boot);
  } else {
    App.boot();
  }
})();
