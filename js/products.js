(function () {
  'use strict';

  var catId = null;
  try {
    catId = new URLSearchParams(location.search).get('cat');
  } catch (e) {}

  var editingId = null;
  var mediaItems = [];
  var mediaLoading = false;
  var saving = false;
  var replaceIndex = null;
  var MAX_MEDIA = 6;
  var MAX_MEDIA_BYTES = 7000000;

  function el(id) { return document.getElementById(id); }

  function cats() { return App.catList(true); }

  function catName(id) {
    var c = (App.state.categories || {})[id];
    return c ? c.name : 'Uncategorized';
  }

  function setNav() {
    document.body.setAttribute('data-nav', catId ? 'products-' + catId : 'products-all');
    App.markActive();
  }

  function title() {
    var t = catId ? catName(catId) : 'All Products';
    el('pgTitle').textContent = t;
    App.pageTitle('Products — ' + t);
  }

  function renderQuickCategories() {
    var box = el('catQuick');
    if (!box) return;
    var html = '<a class="cat-quick-btn' + (!catId ? ' on' : '') + '" href="products.html">All Products</a>';
    cats().forEach(function (c) {
      html += '<a class="cat-quick-btn' + (catId === c.id ? ' on' : '') + '" href="products.html?cat=' + encodeURIComponent(c.id) + '">' +
        // Icon emoji bhi ho sakta hai, Iconify code ya uploaded image bhi —
        // iconHTML teeno sahi dikhata hai, esc() code/URL text chhaap deta tha.
        App.iconHTML(c.icon || '📦') + ' ' + App.esc(c.name) + '</a>';
    });
    html += '<a class="cat-quick-btn add" href="categories.html">＋ New Category</a>';
    box.innerHTML = html;
  }

  function render() {
    setNav();
    title();
    renderQuickCategories();

    if (!App.loaded.products) {
      el('pgSub').textContent = 'Loading products…';
      return;
    }

    var all = App.prodList();
    var list = catId ? all.filter(function (p) { return p.categoryId === catId; }) : all;

    el('pgSub').textContent = list.length + ' product' + (list.length === 1 ? '' : 's') +
      (catId ? ' in this category' : ' in the shop') + ' • changes go live instantly';

    if (!list.length) {
      el('pList').innerHTML = '<div class="empty-box"><div class="big">📦</div><b>No products here yet</b>' +
        'Tap “Add Product” to list your first item with photos or video.<div style="margin-top:14px">' +
        '<button class="btn btn-pri" id="emptyAdd">＋ Add Product</button></div></div>';
      var ea = el('emptyAdd');
      if (ea) ea.addEventListener('click', function () { openModal(null); });
      return;
    }

    el('pList').innerHTML = '<div class="pgrid">' + list.map(cardHTML).join('') + '</div>';
    bindCards();
  }

  function cardHTML(p) {
    var m = App.firstMedia(p);
    var thumb = App.safeImgUrl(p.thumb) || (m ? App.mediaThumb(m, 500) : '');
    var isVideo = p.videoFirst === true || (m && m.type === 'video');
    // inStock = sirf visibility. stockQty 0 = dikhega magar out of stock.
    var hidden = p.inStock === false;
    var qtyOut = typeof p.stockQty === 'number' && p.stockQty <= 0;
    var d = App.discountOf ? App.discountOf(p) : null;
    var mediaCount = p.mediaCount != null ? p.mediaCount : ((p.media || []).length);

    return '<div class="pcard" data-id="' + App.esc(p.id) + '">' +
      '<div class="pc-img">' +
        (thumb ? '<img src="' + App.esc(thumb) + '" alt="" loading="lazy">' : '<div class="ph">🛍️</div>') +
        (isVideo ? '<span class="pc-vid">▶ VIDEO</span>' : '') +
        (d ? '<span class="pc-off">-' + d.pct + '%</span>' : '') +
      '</div>' +
      '<div class="pc-b">' +
        '<div class="pc-n">' + App.esc(p.name) + '</div>' +
        '<div class="pc-p">' + (d
          ? '<s class="pc-was">' + App.fmtKD(d.was) + '</s>' + App.fmtKD(p.price)
          : App.fmtKD(p.price)) + '</div>' +
        '<div class="pc-meta">' +
          '<span class="badge cat">' + App.esc(catName(p.categoryId)) + '</span>' +
          '<span class="badge ' + (hidden || qtyOut ? 'out' : 'stock') + '">' +
            (hidden ? 'Hidden' : (qtyOut ? 'Out of stock' : 'In stock')) + '</span>' +
          (p.stockQty != null ? '<span class="badge cat">Qty ' + App.esc(String(p.stockQty)) + '</span>' : '') +
          (mediaCount ? '<span class="badge cat">🖼 ' + App.esc(String(Number(mediaCount) || 0)) + '</span>' : '') +
        '</div>' +
        '<div class="pc-meta" style="margin-top:4px">' +
          '<label class="switch"><input type="checkbox" class="pc-stock"' + (hidden ? '' : ' checked') + '><i></i></label>' +
          '<small style="font-size:11.5px;color:#6b7280">Website par dikhao</small>' +
        '</div>' +
        '<div class="pc-act">' +
          '<button class="btn btn-ghost btn-sm pc-edit">✏️ Edit</button>' +
          '<button class="btn btn-danger btn-sm pc-del">🗑 Delete</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function bindCards() {
    $$('.pcard').forEach(function (card) {
      var id = card.getAttribute('data-id');
      var p = (App.state.products || {})[id];
      if (!p) return;

      card.addEventListener('click', function (e) {
        if (e.target.closest('button, input, label, a')) return;
        openModal(id);
      });

      var ed = card.querySelector('.pc-edit');
      if (ed) ed.addEventListener('click', function () { openModal(id); });

      var dl = card.querySelector('.pc-del');
      if (dl) dl.addEventListener('click', function () {
        var ok = confirm('Delete "' + p.name + '" permanently?\n\nIt will disappear from the website instantly.');
        if (!ok) return;
        var del = {};
        del['products/' + id] = null;
        del['media/' + id] = null;
        App.DB.ref().update(del).then(function () {
          if (App.logAction) App.logAction('product-delete', p.name || id);
          App.toast('Product deleted ✓', 'ok');
        }).catch(function (e) {
          App.toast('Delete failed: ' + e.message, 'err');
        });
      });

      var st = card.querySelector('.pc-stock');
      if (st) st.addEventListener('change', function () {
        var v = st.checked;
        App.DB.ref('products/' + id).update({
          inStock: v,
          updatedAt: firebase.database.ServerValue.TIMESTAMP
        }).then(function () {
          App.toast(v ? 'Visible on the website ✓' : 'Hidden on the website ✓', 'ok');
        }).catch(function (e) {
          st.checked = !v;
          App.toast('Update failed: ' + e.message, 'err');
        });
      });
    });
  }

  function fillCatSelect(keep) {
    var sel = el('pfCat');
    var cur = keep !== undefined ? keep : sel.value;
    var list = cats();
    sel.innerHTML = (list.length ? '' : '<option value="">— create a category below —</option>') +
      list.map(function (c) {
        return '<option value="' + App.esc(c.id) + '">' + App.esc(c.name) +
          (c.active === false ? ' (inactive)' : '') + '</option>';
      }).join('') +
      '<option value="__new">＋ Create new category…</option>';
    if (cur) {
      if (cur === '__new' || list.some(function (c) { return c.id === cur; })) sel.value = cur;
    }
  }

  function openModal(id) {
    editingId = id;

    var p = id ? (App.state.products || {})[id] : null;
    el('mTitle').textContent = p ? 'Edit Product' : 'Add Product';
    el('pfName').value = p ? (p.name || '') : '';
    el('pfPrice').value = p ? (p.price != null ? p.price : '') : '';
    if (el('pfWas')) el('pfWas').value = p && p.wasPrice != null && p.wasPrice !== '' ? p.wasPrice : '';
    el('pfDesc').value = p ? (p.description || '') : '';
    el('pfOrder').value = p && p.order != null ? p.order : 0;
    el('pfStock').checked = p ? p.inStock !== false : true;
    if (el('pfQty')) el('pfQty').value = p && p.stockQty != null && p.stockQty !== '' ? p.stockQty : '';
    updateStockTxt();
    fillCatSelect();
    if (p && p.categoryId) el('pfCat').value = p.categoryId;
    else if (catId) el('pfCat').value = catId;
    var ncr = el('newCatRow');
    if (ncr) ncr.hidden = el('pfCat').value !== '__new';

    if (App.DB) {
      App.DB.ref('categories').once('value').then(function (snap) {
        App.state.categories = snap.val() || {};
        App.loaded.categories = true;
        var keep = el('pfCat').value;
        fillCatSelect(keep);
        if (p && p.categoryId) el('pfCat').value = p.categoryId;
        else if (!keep && catId) el('pfCat').value = catId;
        if (!cats().length) {
          el('pfCat').value = '__new';
          if (ncr) ncr.hidden = false;
        }
      }).catch(function () {
        App.toast('Could not load categories — check your connection', 'err');
      });
    }

    mediaItems = [];
    mediaLoading = false;
    replaceIndex = null;
    if (p && p.media && p.media.length) {
      mediaItems = p.media.map(function (m) { return { media: m, uploading: false, pct: 100 }; });
    } else if (id) {
      mediaLoading = true;
      App.DB.ref('media/' + id).once('value').then(function (s) {
        if (editingId !== id) return;
        mediaItems = App.hydrateMedia(s.val()).map(function (m) {
          return { media: m, uploading: false, pct: 100 };
        });
        mediaLoading = false;
        renderMedia();
      }).catch(function () {
        if (editingId !== id) return;
        mediaLoading = false;
        renderMedia();
        App.toast('Could not load product media', 'err');
      });
    }
    renderMedia();

    el('mMask').classList.add('on');
    el('pModal').classList.add('on');
    setTimeout(function () { el('pfName').focus(); }, 260);
  }

  function closeModal() {
    el('mMask').classList.remove('on');
    el('pModal').classList.remove('on');
    // Save chalte hue modal band ho jaye to editingId/media saaf mat karo —
    // warna finishSave edit ki jagah naya (duplicate) product bana deta tha.
    if (saving) return;
    editingId = null;
    mediaItems = [];
    mediaLoading = false;
    replaceIndex = null;
  }

  function updateStockTxt() {
    var on = el('pfStock').checked;
    var t = el('pfStockTxt');
    t.textContent = on
      ? 'Website par dikhao — ON (product website par dikhega)'
      : 'Website par dikhao — OFF (product website se hidden rahega)';
    t.style.color = on ? '#16a34a' : '#dc2626';
    var field = el('pfStock').closest('.field');
    var lab = field ? field.querySelector('label') : null;
    if (lab) lab.textContent = 'Website par dikhao';
    var qty = el('pfQty');
    var tip = qty && qty.parentNode ? qty.parentNode.querySelector('.tip') : null;
    if (tip) tip.textContent = 'Stock quantity alag hai: 0 ho to product website par dikhega magar Out of Stock badge ke saath aur Add band rahega. Khaali chhodo to unlimited.';
  }

  function renderMedia() {
    var box = el('pfMedia');
    if (!box) return;

    var out = '';
    for (var i = 0; i < MAX_MEDIA; i++) {
      var it = mediaItems[i];
      var n = i + 1;
      var badge = i === 0
        ? '<span class="mi-badge is-main">MAIN</span>'
        : '<span class="mi-badge">SLOT ' + n + '</span>';

      if (!it) {
        out += '<div class="mitem is-empty" data-i="' + i + '">' +
          '<div class="mi-thumb mi-add" aria-hidden="true">＋</div>' +
          '<div class="mi-info"><b>Slot ' + n + ' empty</b><small>' +
            (i === 0 ? 'Main photo — shown first everywhere' : 'Photos / videos, order 2–6') +
          '</small></div>' + badge +
          '<button class="icbtn" data-i="' + i + '" data-act="pick" title="Add to slot ' + n + '">＋</button>' +
        '</div>';
        continue;
      }

      if (it.uploading) {
        out += '<div class="mitem" data-i="' + i + '">' +
          '<div class="mi-thumb">⏳</div>' +
          '<div class="mi-info"><b>Uploading…</b><small>' + (it.file ? App.esc(it.file.name) : '') + '</small>' +
          '<div class="mprog"><i style="width:' + (it.pct || 0) + '%"></i></div></div>' +
          badge +
          '<button class="icbtn danger" data-i="' + i + '" data-act="cancel">✕</button>' +
        '</div>';
        continue;
      }

      if (it.err) {
        out += '<div class="mitem err" data-i="' + i + '">' +
          '<div class="mi-thumb">⚠️</div>' +
          '<div class="mi-info"><b>Upload failed</b><small>' + App.esc(it.err) + '</small></div>' +
          badge +
          '<button class="icbtn danger" data-i="' + i + '" data-act="remove">✕</button>' +
        '</div>';
        continue;
      }

      var m = it.media || {};
      var t = App.mediaThumb(m, 200);
      out += '<div class="mitem" data-i="' + i + '">' +
        '<div class="mi-thumb">' + (t ? '<img src="' + App.esc(t) + '" alt="">' : '🖼️') + '</div>' +
        '<div class="mi-info"><b>' + (m.type === 'video' ? '▶ Video' : 'Photo') +
          (m.bytes ? ' · ' + Math.round(m.bytes / 1024) + ' KB' : '') + '</b>' +
          '<small>' + App.esc(String(m.format || m.publicId || '').slice(-38)) + '</small></div>' +
        badge +
        (i > 0 ? '<button class="icbtn" data-i="' + i + '" data-act="cover" title="Move to MAIN slot">★</button>' : '') +
        '<button class="icbtn" data-i="' + i + '" data-act="pick" title="Replace this slot">↻</button>' +
        '<button class="icbtn danger" data-i="' + i + '" data-act="remove" title="Empty this slot">✕</button>' +
      '</div>';
    }

    box.innerHTML = out;
  }

  function onMediaClick(e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var i = Number(b.getAttribute('data-i'));
    var act = b.getAttribute('data-act');

    if (act === 'pick') {
      var f = el('pfFile');
      if (mediaLoading) { App.toast('Product media is still loading — wait a second', 'err'); return; }
      replaceIndex = i;
      f.value = '';
      f.click();
      return;
    }
    if (act === 'remove' || act === 'cancel') {
      var it = mediaItems[i];
      if (it) it.cancelled = true;
      // Clear this slot only — splicing shifted every later slot up, so the
      // wrong photo looked like it had been deleted.
      mediaItems[i] = null;
      renderMedia();
    }
    if (act === 'cover' && i > 0) {
      var m = mediaItems[i];
      mediaItems[i] = mediaItems[0];
      mediaItems[0] = m;
      renderMedia();
      App.toast('Moved to the MAIN slot ✓', 'ok');
    }
  }

  function addFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    var slot = replaceIndex;
    replaceIndex = null;
    if (!files.length) return;

    // Replacing a specific slot: swap only that one file in.
    if (slot != null) {
      var old = mediaItems[slot];
      if (old) old.cancelled = true;
      (function (file, at) {
        var item = { file: file, uploading: true, pct: 0 };
        mediaItems[at] = item;
        renderMedia();

        App.cloudUpload(file, function (p) {
          item.pct = p;
          renderMedia();
        }).then(function (media) {
          if (item.cancelled) return;
          item.uploading = false;
          item.media = media;
          item.pct = 100;
          renderMedia();
        }).catch(function (err) {
          if (item.cancelled) return;
          item.uploading = false;
          item.err = err.message;
          renderMedia();
        });
      })(files[0], slot);
      return;
    }

    for (var i = 0; i < files.length; i++) {
      var firstEmpty = -1;
      for (var k = 0; k < MAX_MEDIA; k++) if (!mediaItems[k]) { firstEmpty = k; break; }

      if (firstEmpty < 0) {
        App.toast('All ' + MAX_MEDIA + ' slots are full — use ↻ to replace one', 'err');
        break;
      }
      var f = files[i];
      var isV = /^video\//.test(f.type || '');
      if (isV && f.size > App.VIDEO_MAX_BYTES) {
        App.toast('"' + f.name + '" is bigger than 20 MB — trim it first', 'err');
        continue;
      }
      if (!isV && f.size > 25 * 1024 * 1024) {
        App.toast('"' + f.name + '" is bigger than 25 MB — use a smaller photo', 'err');
        continue;
      }
      (function (file, at) {
        var item = { file: file, uploading: true, pct: 0 };
        mediaItems[at] = item;
        renderMedia();

        App.cloudUpload(file, function (p) {
          item.pct = p;
          renderMedia();
        }).then(function (media) {
          if (item.cancelled) return;
          item.uploading = false;
          item.media = media;
          item.pct = 100;
          renderMedia();
        }).catch(function (err) {
          if (item.cancelled) return;
          item.uploading = false;
          item.err = err.message;
          renderMedia();
        });
      })(f, firstEmpty);
    }
  }

  function save() {
    if (saving) { App.toast('Pehla save abhi chal raha hai — ek second ruko', 'err'); return; }
    if (mediaLoading) {
      App.toast('Product ki photos/videos abhi load ho rahi hain — load hone ke baad Save karo, warna media delete ho jayega', 'err');
      return;
    }
    var saveId = editingId;
    var wasEditProduct = !!saveId;
    var name = el('pfName').value.trim();
    var price = parseFloat(el('pfPrice').value);
    var cat = el('pfCat').value;

    if (!name) { App.toast('Enter the product name', 'err'); el('pfName').focus(); return; }
    if (!isFinite(price) || price < 0) { App.toast('Enter a valid price in KD', 'err'); el('pfPrice').focus(); return; }
    if (!cat || cat === '__new') { App.toast('Select a category — or finish creating the new one below the list', 'err'); el('pfCat').focus(); return; }

    // Stock quantity is optional: empty means "unlimited". 0 means visible
    // but out of stock — it does NOT touch the visibility switch (inStock).
    var pfw = el('pfWas');
    var rawWas = String(pfw && pfw.value != null ? pfw.value : '').trim();
    var wasPrice = null;
    if (rawWas !== '') {
      var nw = Number(rawWas);
      if (!isFinite(nw) || nw < 0) { App.toast('Original price must be 0 or more', 'err'); if (pfw) pfw.focus(); return; }
      if (nw > 0 && nw < price) { App.toast('Original price must be HIGHER than the sale price', 'err'); if (pfw) pfw.focus(); return; }
      if (nw === 0 || nw === price) { wasPrice = null; }
      else { wasPrice = Math.round(nw * 1000) / 1000; }
    }

    var pfq = el('pfQty');
    var rawQty = String(pfq && pfq.value != null ? pfq.value : '').trim();
    var stockQty = null;
    if (rawQty !== '') {
      var nq = Number(rawQty);
      if (!isFinite(nq) || nq < 0) { App.toast('Stock quantity must be 0 or more', 'err'); if (pfq) pfq.focus(); return; }
      stockQty = Math.floor(nq);
    }
    var inStockOn = el('pfStock').checked;
    var desc = el('pfDesc').value.trim();
    var orderVal = parseInt(el('pfOrder').value, 10) || 0;


    var stillUploading = mediaItems.some(function (it) { return it && it.uploading; });
    if (stillUploading) { App.toast('Please wait — a file is still uploading', 'err'); return; }

    var items = mediaItems
      .filter(function (it) { return it && !it.err && it.media && (it.media.url || it.media._b64 || it.media.ch); })
      .map(function (it) { return it.media; });

    if (items.length > MAX_MEDIA) {
      App.toast('Maximum ' + MAX_MEDIA + ' photos/videos per product', 'err');
      return;
    }

    // Videos over one RTDB string are stored as `ch/*` chunks. They stay out
    // of the main update (16 MB write cap) and are pushed slot by slot after.
    var mediaObj = {};
    var chunks = [];
    items.forEach(function (m, i) {
      var slot = 'm' + i;
      if (!m.chunked) { mediaObj[slot] = m; return; }
      var parts = m._b64 ? App.splitB64(m._b64) : [];
      if (!parts.length && m.ch) {
        parts = Object.keys(m.ch)
          .sort(function (a, b) { return (Number(a) || 0) - (Number(b) || 0); })
          .map(function (k) { return m.ch[k]; });
      }
      var slim = {};
      for (var k in m) if (k !== '_b64' && k !== 'ch' && k !== 'url') slim[k] = m[k];
      slim.chunked = true;
      slim.head = m.head || App.videoHead(m.format, m.url || '');
      slim.url = '';
      mediaObj[slot] = slim;
      if (parts.length) chunks.push({ slot: slot, parts: parts });
    });

    var first = items[0] || null;
    var videoFirst = !!(first && first.type === 'video');

    var sizeBytes = 0;
    try { sizeBytes = JSON.stringify(mediaObj).length; } catch (e) { sizeBytes = MAX_MEDIA_BYTES + 1; }
    if (sizeBytes > MAX_MEDIA_BYTES) {
      App.toast('Media too big (' + Math.round(sizeBytes / 1000000) + ' MB) — max 7 MB total. Use fewer/smaller files.', 'err');
      return;
    }

    var btn = el('mSave');
    saving = true;
    btn.disabled = true;
    btn.textContent = 'Submitting…';

    var thumbP = '';
    var miniP = '';
    if (first) {
      var src = first.type === 'video' ? (first.thumb || '') : first.url;
      thumbP = App.makeVariant(src, 480, 0.72);
      miniP = App.makeVariant(src, 110, 0.6);
    }

    var finishSave = function (thumb, mini) {
      // Purane product ke extra fields (jo is form mein nahi hain) preserve
      // karo — pehle poora node naye data se badal jata tha aur woh fields
      // hamesha ke liye ud jate the. media alag node mein hai, woh purana
      // wala yahan mat rakho warna stale media dikhega.
      var data = {};
      if (saveId) {
        var oldP = (App.state.products || {})[saveId] || {};
        for (var ok in oldP) {
          if (ok !== 'id' && ok !== 'media') data[ok] = oldP[ok];
        }
      }
      Object.assign(data, {
        name: name,
        price: Math.round(price * 1000) / 1000,
        wasPrice: wasPrice,
        categoryId: cat,
        description: desc,
        inStock: inStockOn,
        stockQty: stockQty,
        order: orderVal,
        mediaCount: items.length,
        thumb: thumb || '',
        mini: mini || thumb || '',
        videoFirst: videoFirst,
        updatedAt: firebase.database.ServerValue.TIMESTAMP
      });

      var key = saveId;
      if (!key) {
        key = App.DB.ref('products').push().key;
        // Nayi key foran editingId bana do: video chunk fail ho jaye to
        // dobara Save wohi product update karega, duplicate naya product
        // nahi banega (pehle har retry ek aur aadha product chhod jata tha).
        editingId = key;
        saveId = key;
        data.createdAt = firebase.database.ServerValue.TIMESTAMP;
      } else {
        data.createdAt = ((App.state.products || {})[saveId] || {}).createdAt || firebase.database.ServerValue.TIMESTAMP;
      }

      var upd = {};
      upd['products/' + key] = data;
      upd['media/' + key] = items.length ? mediaObj : null;

      var writeChunks = function (idx) {
        if (idx >= chunks.length) return Promise.resolve();
        var c = chunks[idx];
        var base = 'media/' + key + '/' + c.slot + '/ch';
        var step = function (n) {
          if (n >= c.parts.length) return writeChunks(idx + 1);
          btn.textContent = 'Saving video ' + (idx + 1) + '/' + chunks.length +
            ' — part ' + (n + 1) + '/' + c.parts.length;
          return App.DB.ref(base + '/' + n).set(c.parts[n]).then(function () { return step(n + 1); });
        };
        return step(0);
      };

      var done = function () {
        saving = false;
        btn.disabled = false;
        btn.textContent = '✅ Submit Product';
        if (editingId === saveId) closeModal();
        if (App.logAction) App.logAction(wasEditProduct ? 'product-edit' : 'product-add', name);
        App.toast('Product saved — live on website ✓', 'ok');
      };
      var failed = function (e) {
        saving = false;
        btn.disabled = false;
        btn.textContent = '✅ Submit Product';
        // editingId wohi key rehti hai, is liye dobara Save dabane se wohi
        // (aadha) product pura hoga — duplicate nahi banega. Modal band
        // karke dobara Add karne se duplicate ban sakta hai, is liye
        // yahin se retry karne ko kaho.
        App.toast('Save failed: ' + (e && e.message ? e.message : '') +
          ' — yahin dobara Save dabao, duplicate product nahi banega', 'err');
      };

      App.DB.ref().update(upd)
        .then(function () { return writeChunks(0); })
        .then(done)
        .catch(failed);
    };

    if (first && thumbP && thumbP.then) {
      thumbP.then(function (thumb) {
        return miniP.then(function (mini) { finishSave(thumb, mini); });
      }).catch(function () { finishSave('', ''); });
    } else {
      finishSave('', '');
    }
  }

  function bindStatic() {
    el('btnAdd').addEventListener('click', function () { openModal(null); });
    el('mClose').addEventListener('click', closeModal);
    el('mCancel').addEventListener('click', closeModal);
    el('mMask').addEventListener('click', closeModal);
    el('mSave').addEventListener('click', save);
    el('pfStock').addEventListener('change', updateStockTxt);

    var drop = el('pfDrop');
    var file = el('pfFile');
    drop.addEventListener('click', function () { file.click(); });
    file.addEventListener('change', function () {
      addFiles(file.files);
      file.value = '';
    });
    drop.addEventListener('dragover', function (e) {
      e.preventDefault();
      drop.classList.add('over');
    });
    drop.addEventListener('dragleave', function () { drop.classList.remove('over'); });
    drop.addEventListener('drop', function (e) {
      e.preventDefault();
      drop.classList.remove('over');
      if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
    });

    el('pfMedia').addEventListener('click', onMediaClick);

    el('pfCat').parentNode.insertAdjacentHTML('beforeend',
      '<div class="newcat" id="newCatRow" hidden>' +
        '<input id="ncName" type="text" maxlength="40" placeholder="Category name (e.g. Drill Machine)">' +
        '<input id="ncIcon" type="text" maxlength="120" placeholder="📺" value="📺" title="Icon">' +
        '<button type="button" class="btn btn-pri btn-sm" id="ncSave">＋ Add</button>' +
        '<button type="button" class="btn btn-ghost btn-sm" id="ncCancel">Cancel</button>' +
      '</div>');

    el('pfCat').addEventListener('change', function () {
      var row = el('newCatRow');
      if (el('pfCat').value === '__new') {
        row.hidden = false;
        setTimeout(function () { el('ncName').focus(); }, 60);
      } else {
        row.hidden = true;
      }
    });

    el('ncCancel').addEventListener('click', function () {
      el('newCatRow').hidden = true;
      el('ncName').value = '';
      fillCatSelect();
      if (el('pfCat').value === '__new') el('pfCat').value = '';
    });

    el('ncSave').addEventListener('click', function () {
      var name = el('ncName').value.trim();
      if (!name) { App.toast('Type the category name', 'err'); el('ncName').focus(); return; }
      if (!App.DB) { App.toast('Not connected yet — wait a moment', 'err'); return; }
      var btn = el('ncSave');
      btn.disabled = true;
      var maxOrder = 0;
      App.catList(true).forEach(function (c) {
        if (typeof c.order === 'number' && c.order > maxOrder) maxOrder = c.order;
      });
      var key = App.DB.ref('categories').push().key;
      var data = {
        name: name,
        icon: (el('ncIcon').value || '🛍️').trim(),
        active: true,
        order: maxOrder + 1,
        createdAt: firebase.database.ServerValue.TIMESTAMP
      };
      App.DB.ref('categories/' + key).set(data).then(function () {
        App.state.categories = App.state.categories || {};
      App.state.categories[key] = data;
        App.fire('categories', App.state.categories);
        btn.disabled = false;
        el('newCatRow').hidden = true;
        el('ncName').value = '';
        fillCatSelect(key);
        App.toast('Category "' + name + '" created ✓', 'ok');
      }).catch(function (e) {
        btn.disabled = false;
        App.toast('Could not create: ' + (e && e.message ? e.message : ''), 'err');
      });
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && el('pModal').classList.contains('on')) closeModal();
    });
  }

  bindStatic();

  App.onAuth(function () {
    App.on('categories', render);
    App.on('products', render);
  });
})();
