/**
 * 安星水產「團購查詢」同步腳本（Google Apps Script，綁定在團購試算表上）
 *
 * 用途：讓後台「團購查詢」頁，透過 Cloudflare Worker 安全地查詢、勾選取貨、修改備註。
 * 安全：
 *  - 共用密鑰（SECRET）只放在這個腳本的「指令碼屬性」，不寫在程式碼裡，也不進 GitHub。
 *  - 只有 Worker 知道密鑰；Worker 會先驗證後台管理員／店員登入，才會呼叫這裡。
 *  - 修改既有資料限 A/B/P 欄；新增只在指定分頁插入一筆訂單，保留既有列與公式。
 *  - 每次寫入前會重新核對該列的「客戶＋品項＋數量＋金額」與目前的勾選／備註；
 *    列被排序或有人同時改過，就拒絕寫入並回報衝突，不會寫錯列。
 */

// ===== 設定（欄位位置：A=1）=====
var GB = {
  SPREADSHEET_ID: '1pjTOojFm4-_rGpGGN9Nv31GCdYMPtSDQkfn8vbyBFLQ',
  TABS: {
    arrived:    { gid: 1505777704, label: '已到貨', pickupCol: 16 }, // 「團購登記表」，P 欄＝取貨時間
    notArrived: { gid: 1460314999, label: '未到貨', pickupCol: 0 }   // 「結單未到貨」
  },
  COL: { CHECK: 1, NOTE: 2, NAME: 3, ITEM: 4, QTY: 5, PRICE: 6, SUBTOTAL: 13, PHOTO: 14 },
  FIRST_ROW: 2,
  LAST_COL: 16,           // 讀到 P 欄
  MAX_ROWS: 300,          // 單次查詢最多回傳幾列
  MAX_NOTE: 200,
  LOG_SHEET: '團購查詢紀錄',
  TZ: 'Asia/Taipei'
};

function doGet() {
  return gbJson_({ ok: true, service: 'groupbuy-sync', version: '2026-12-16-pending-products' });
}

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var secret = PropertiesService.getScriptProperties().getProperty('SECRET');
    if (!secret || secret.length < 16) return gbJson_({ ok: false, code: 'NOT_CONFIGURED', error: '腳本尚未設定 SECRET' });
    if (!gbSame_(String(body.secret || ''), secret)) return gbJson_({ ok: false, code: 'FORBIDDEN', error: '密鑰不正確' });
    if (body.action === 'ping') return gbJson_({ ok: true });
    if (body.action === 'sheet') return gbJson_(gbSheetView_(body));
    if (body.action === 'products') return gbJson_(gbProducts_(String(body.q || ''), String(body.tab || '')));
    if (body.action === 'search') return gbJson_(gbSearch_(String(body.q || '')));
    if (body.action === 'update') return gbJson_(gbUpdate_(body));
    if (body.action === 'create') return gbJson_(gbCreate_(body));
    if (body.action === 'checkout') return gbJson_(gbCheckout_(body));
    if (body.action === 'arrivalPreview') return gbJson_(gbArrivalPreview_(String(body.item || '')));
    if (body.action === 'arrival') return gbJson_(gbArrival_(body));
    return gbJson_({ ok: false, code: 'BAD_ACTION', error: '不支援的動作' });
  } catch (err) {
    return gbJson_({ ok: false, code: 'ERROR', error: String(err && err.message || err) });
  }
}

/**
 * 一次性設定：只有缺少 SECRET 時才產生共用密鑰並存進「指令碼屬性」。
 * 密鑰不輸出到執行記錄；由店主從指令碼屬性安全設定 Worker 的 GROUPBUY_SECRET。重跑保留原值。
 */
function setupSecret() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('SECRET')) { Logger.log('同步密鑰已存在，保留原值'); return; }
  var s = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  props.setProperty('SECRET', s);
  Logger.log('同步密鑰已建立（不顯示密鑰內容）');
}

// ===== 工具 =====
function gbJson_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function gbSame_(a, b) {
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function gbSheet_(tab) {
  var cfg = GB.TABS[tab];
  if (!cfg) throw new Error('不明的分頁');
  var sheets = SpreadsheetApp.openById(GB.SPREADSHEET_ID).getSheets();
  for (var i = 0; i < sheets.length; i++) if (sheets[i].getSheetId() === cfg.gid) return sheets[i];
  throw new Error('找不到分頁（' + cfg.label + '）');
}
function gbText_(v) { return String(v === null || v === undefined ? '' : v).trim(); }
/** 列的指紋：客戶、品項、數量、金額（用顯示文字）。 */
function gbFp_(row) {
  var c = GB.COL;
  return [row[c.NAME - 1], row[c.ITEM - 1], row[c.QTY - 1], row[c.PRICE - 1]].map(gbText_).join('\u001f');
}
function gbIsChecked_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }

/** 讀指定列（1 起算）→ 物件。values 用於勾選（布林），display 用於其餘文字。 */
function gbReadRow_(sheet, tab, rowNo) {
  var rg = sheet.getRange(rowNo, 1, 1, GB.LAST_COL);
  var vals = rg.getValues()[0], disp = rg.getDisplayValues()[0], c = GB.COL;
  var dv = sheet.getRange(rowNo, c.CHECK).getDataValidation();
  var canTick = !!dv && dv.getCriteriaType() === SpreadsheetApp.DataValidationCriteria.CHECKBOX;
  var metadata = sheet.getRange(rowNo, 1, 1, sheet.getMaxColumns()).getDeveloperMetadata();
  var createdId = '';
  metadata.forEach(function (m) { if (m.getKey() === 'GB_CREATE_ID') createdId = m.getValue(); });
  return gbRow_(tab, rowNo, vals, disp, canTick, createdId);
}
function gbRow_(tab, rowNo, vals, disp, canTick, createdId) {
  var c = GB.COL, cfg = GB.TABS[tab];
  return {
    tab: tab, row: rowNo,
    fp: gbFp_(disp) + (createdId ? '\u001f' + createdId : ''),
    checked: gbIsChecked_(vals[c.CHECK - 1]),
    canTick: canTick,
    note: gbText_(disp[c.NOTE - 1]),
    name: gbText_(disp[c.NAME - 1]),
    item: gbText_(disp[c.ITEM - 1]),
    qty: gbText_(disp[c.QTY - 1]),
    price: gbText_(disp[c.PRICE - 1]),
    subtotal: gbText_(disp[c.SUBTOTAL - 1]),
    photo: gbText_(disp[c.PHOTO - 1]),
    pickedAt: cfg.pickupCol ? gbText_(disp[cfg.pickupCol - 1]) : ''
  };
}

/** 相鄰命中列合併讀取；不快取取貨狀態，仍直接讀取試算表目前內容。 */
function gbReadRows_(sheet, tab, numbers) {
  if (!numbers.length) return [];
  var ids = {};
  sheet.createDeveloperMetadataFinder().withKey('GB_CREATE_ID').find().forEach(function (m) {
    var row = m.getLocation().getRow();
    if (row) ids[row.getRow()] = m.getValue();
  });
  var out = [], i = 0;
  while (i < numbers.length) {
    var first = numbers[i], end = i;
    while (end + 1 < numbers.length && numbers[end + 1] - numbers[end] <= 64 && numbers[end + 1] - first < 512) end++;
    var rg = sheet.getRange(first, 1, numbers[end] - first + 1, GB.LAST_COL);
    var vals = rg.getValues(), disp = rg.getDisplayValues();
    var validations = sheet.getRange(first, 1, numbers[end] - first + 1, 1).getDataValidations();
    for (; i <= end; i++) {
      var n = numbers[i], offset = n - first, dv = validations[offset][0];
      out.push(gbRow_(tab, n, vals[offset], disp[offset], !!dv && dv.getCriteriaType() === SpreadsheetApp.DataValidationCriteria.CHECKBOX, ids[n] || ''));
    }
  }
  return out;
}

/** 在姓名欄（C）找包含關鍵字的列號（不分大小寫）。exact=true 時要整格相符。 */
function gbFindRows_(sheet, text, exact) {
  var last = sheet.getMaxRows();
  if (last < GB.FIRST_ROW) return [];
  var range = sheet.getRange(GB.FIRST_ROW, GB.COL.NAME, last - GB.FIRST_ROW + 1, 1);
  var found = range.createTextFinder(text).matchCase(false).matchEntireCell(!!exact).findAll();
  var rows = found.map(function (r) { return r.getRow(); });
  rows.sort(function (a, b) { return a - b; });
  return rows;
}

// ===== 查詢 =====
/** 唯讀分頁：只讀固定兩個分頁的 A:P 顯示值，沒有任何寫入動作。 */
function gbSheetView_(b) {
  if (!GB.TABS[b.tab] && b.tab !== 'picked') return { ok: false, code: 'BAD_TAB' };
  var page = Number(b.page || 0), size = 100;
  if (!Number.isInteger(page) || page < 0 || page > 10000) return { ok: false, code: 'BAD_ROW' };
  var sheet = gbSheet_(b.tab === 'picked' ? 'arrived' : b.tab), total = Math.max(0, sheet.getLastRow() - 1);
  var numbers = null;
  if (b.tab !== 'notArrived') {
    var states = total ? sheet.getRange(2, 1, total, 4).getValues() : [];
    numbers = [];
    states.forEach(function (r, i) {
      if (gbText_(r[2]) && gbText_(r[3]) && gbIsChecked_(r[0]) === (b.tab === 'picked')) numbers.push(i + 2);
    });
    total = numbers.length;
  }
  page = Math.min(page, Math.max(0, Math.ceil(total / size) - 1));
  var start = 2 + page * size, count = Math.min(size, Math.max(0, total - page * size));
  var rowNumbers = numbers ? numbers.slice(page * size, (page + 1) * size) : Array.from({length:count}, function (_, i) { return start + i; });
  var rows = [];
  if (rowNumbers.length) {
    var first = rowNumbers[0], last = rowNumbers[rowNumbers.length - 1];
    var values = sheet.getRange(first, 1, last - first + 1, GB.LAST_COL).getDisplayValues();
    rows = rowNumbers.map(function (r) { return values[r - first]; });
  }
  return { ok: true, tab: b.tab, page: page, total: total, rowNumbers: rowNumbers,
    headers: sheet.getRange(1, 1, 1, GB.LAST_COL).getDisplayValues()[0],
    rows: rows };
}
/** 品項可出現在 D/G/J 欄；跨兩表搜尋並去重，不回傳客戶資料。 */
function gbProducts_(q, tab) {
  q = gbText_(q).toLowerCase();
  if (tab && tab !== 'notArrived') return { ok: false, code: 'BAD_TAB' };
  if (q.length > 200) return { ok: false, code: 'BAD_QUERY' };
  var names = null, cache = CacheService.getScriptCache(), key = 'GB_PRODUCT_NAMES_V1' + (tab ? '_PENDING' : '');
  try { names = JSON.parse(cache.get(key) || 'null'); } catch (_) {}
  if (!Array.isArray(names)) {
  names = [];
  var seen = Object.create(null);
  (tab ? ['notArrived'] : ['arrived', 'notArrived']).forEach(function (sheetTab) {
    var sheet = gbSheet_(sheetTab), last = sheet.getLastRow();
    if (last < 2) return;
    var values = sheet.getRange(2, 2, last - 1, 9).getDisplayValues();
    values.forEach(function (row) {
      if (tab && (!gbText_(row[1]) || gbText_(row[0]) === '公告')) return;
      [2, 5, 8].forEach(function (col) {
        var name = gbText_(row[col]);
        if (!name || seen[name]) return;
        seen[name] = true;
        names.push(name);
      });
    });
  });
  // CacheService 每筆上限 100KB；只快取商品名稱，沒有客戶或訂單資料。
  var encoded = JSON.stringify(names);
  if (encoded.length < 25000) { try { cache.put(key, encoded, 120); } catch (_) {} }
  }
  var matches = names.filter(function (name) { return name.toLowerCase().indexOf(q) >= 0; });
  return { ok: true, products: matches.slice(0, 50), truncated: matches.length > 50 };
}
function gbSearch_(q) {
  q = gbText_(q);
  if (!q) return { ok: false, code: 'BAD_QUERY', error: '請輸入客戶名稱' };
  if (q.length > 60) return { ok: false, code: 'BAD_QUERY', error: '關鍵字過長' };
  var out = [], truncated = false;
  ['arrived', 'notArrived'].forEach(function (tab) {
    var sheet = gbSheet_(tab);
    var numbers = gbFindRows_(sheet, q, false);
    // 公告／空白品項不占結果額度；每批最多讀 300 筆。
    for (var start = 0; start < numbers.length && out.length < GB.MAX_ROWS; start += GB.MAX_ROWS) {
     gbReadRows_(sheet, tab, numbers.slice(start, start + GB.MAX_ROWS)).forEach(function (r) {
      if (out.length >= GB.MAX_ROWS) { truncated = true; return; }
      if (!r.name || !r.item) return;           // 空白列、公告列略過
      if (r.note === '公告') return;
      out.push(r);
     });
    }
    if (start < numbers.length) truncated = true;
  });
  return { ok: true, rows: out, truncated: truncated };
}

// ===== 新增 =====
function gbDigest_(value) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(value)));
}
/** 未到貨表可在 D/G/J 各登記一項；精確選品，不連帶搬走同列的其他商品。 */
function gbArrivalPlan_(item) {
  item = gbText_(item);
  if (!item || item.length > 200) throw new Error('請選擇完整商品名稱');
  var sheet = gbSheet_('notArrived'), numbers = {}, last = sheet.getLastRow();
  if (last >= GB.FIRST_ROW) [4,7,10].forEach(function (col) {
    sheet.getRange(GB.FIRST_ROW, col, last - GB.FIRST_ROW + 1, 1).createTextFinder(item).matchCase(false).matchEntireCell(true).findAll().forEach(function (r) { numbers[r.getRow()] = true; });
  });
  var rows = Object.keys(numbers).map(Number).sort(function(a,b){return a-b;});
  if (rows.length > GB.MAX_ROWS) throw new Error('此商品超過 ' + GB.MAX_ROWS + ' 列，請先在試算表分批整理');
  var sources = [], entries = [], i = 0;
  while (i < rows.length) {
    var first = rows[i], end = i;
    while (end + 1 < rows.length && rows[end + 1] - rows[end] <= 64 && rows[end + 1] - first < 512) end++;
    var displays = sheet.getRange(first, 1, rows[end] - first + 1, GB.LAST_COL).getDisplayValues();
    for (; i <= end; i++) {
      var row = rows[i], disp = displays[row - first], name = gbText_(disp[2]);
      if (!name || gbText_(disp[1]) === '公告') continue;
      var source = { row: row, disp: disp, selected: [] };
      [3,6,9].forEach(function (slot) {
        if (gbText_(disp[slot]).toLowerCase() !== item.toLowerCase()) return;
        var qty = Number(gbText_(disp[slot + 1]).replace(/[$,\s]/g,'')), price = Number(gbText_(disp[slot + 2]).replace(/[$,\s]/g,''));
        if (!gbText_(disp[slot + 1]) || !gbText_(disp[slot + 2]) || !Number.isSafeInteger(qty) || qty < 1 || qty > 9999 || !Number.isSafeInteger(price) || price < 0 || price > 1000000)
          throw new Error('未到貨第 ' + row + ' 列的數量或單價異常，請先核對');
        source.selected.push(slot);
        entries.push({ row: row, name: name, qty: qty, price: price, subtotal: qty * price, note: gbText_(disp[1]), photo: slot === 3 ? gbText_(disp[13]) : '' });
      });
      if (source.selected.length) sources.push(source);
    }
  }
  if (entries.length > GB.MAX_ROWS) throw new Error('本次超過 ' + GB.MAX_ROWS + ' 筆，請先在試算表分批整理');
  return { item: item, sources: sources, entries: entries, revision: gbDigest_({item:item,sources:sources}) };
}
function gbArrivalPreview_(item) {
  try {
    var plan = gbArrivalPlan_(item), names = [];
    plan.entries.forEach(function(e){if(names.indexOf(e.name)<0)names.push(e.name);});
    return {ok:true,item:plan.item,revision:plan.revision,rows:plan.entries.map(function(e){return {row:e.row,name:e.name,qty:e.qty,price:e.price,subtotal:e.subtotal,note:e.note};}),names:names,
      count:plan.entries.length,qty:plan.entries.reduce(function(n,e){return n+e.qty;},0),total:plan.entries.reduce(function(n,e){return n+e.subtotal;},0)};
  } catch(e) { return {ok:false,code:'BAD_ARRIVAL',error:String(e.message || e)}; }
}
function gbArrival_(b) {
  if (!/^[a-f0-9-]{36}$/i.test(String(b.requestId || '')) || typeof b.revision !== 'string' || b.revision.length > 100)
    return {ok:false,code:'BAD_ARRIVAL',error:'搬移識別不正確，請重新預覽'};
  var props = PropertiesService.getScriptProperties(), key = 'GB_ARRIVAL_' + b.requestId, signature = gbDigest_({item:b.item,revision:b.revision});
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return {ok:false,code:'BUSY',error:'試算表忙碌中，請稍後再試'};
  try {
    var prior = JSON.parse(props.getProperty(key) || 'null');
    if (prior) {
      if (prior.signature !== signature) return {ok:false,code:'BAD_ARRIVAL',error:'同次搬移內容不同，請重新預覽'};
      if (prior.done) return {ok:true,receipt:prior.receipt};
      return {ok:false,code:'REVIEW_ARRIVAL',error:'這次搬移曾中斷，請先核對已到貨與未到貨表，勿重複搬移。識別：' + b.requestId};
    }
    var journals=props.getProperties();
    for(var journalKey in journals){if(journalKey.indexOf('GB_ARRIVAL_')===0){try{var pending=JSON.parse(journals[journalKey]);if(!pending.done&&pending.item===b.item)return {ok:false,code:'REVIEW_ARRIVAL',error:'這個商品有尚未核對完成的搬移，請先檢查兩個分頁，勿另開重複搬移'};}catch(_){}}}
    var plan;
    try { plan = gbArrivalPlan_(b.item); } catch(e) { return {ok:false,code:'BAD_ARRIVAL',error:String(e.message || e)}; }
    if (!plan.entries.length || plan.revision !== b.revision) return {ok:false,code:'ROW_MOVED',error:'商品、名單、數量或備註已變動，請重新預覽後再搬移'};
    // 包含同列其他品項的數量／單價也先驗證，避免搬移後無法重算剩餘小計。
    var updates = plan.sources.map(function(s){
      var remaining=[];
      [3,6,9].forEach(function(slot){if(s.selected.indexOf(slot)>=0||!gbText_(s.disp[slot]))return;
        var q=Number(gbText_(s.disp[slot+1]).replace(/[$,\s]/g,'')),p=Number(gbText_(s.disp[slot+2]).replace(/[$,\s]/g,''));
        if(!gbText_(s.disp[slot+1])||!gbText_(s.disp[slot+2])||!Number.isSafeInteger(q)||q<1||!Number.isSafeInteger(p)||p<0)throw new Error('同列其他商品數量或單價異常，請先核對第 '+s.row+' 列');
        remaining.push({item:gbText_(s.disp[slot]),qty:q,price:p});
      });
      var expected=remaining.reduce(function(n,e){return n+e.qty*e.price;},0)+plan.entries.filter(function(e){return e.row===s.row;}).reduce(function(n,e){return n+e.subtotal;},0);
      var existing=gbText_(s.disp[12]);
      if(existing&&Number(existing.replace(/[$,\s]/g,''))!==expected)throw new Error('第 '+s.row+' 列的 M 欄小計與數量、單價不一致，請先核對再搬移');
      return {row:s.row,remaining:remaining};
    });
    var now=Date.now(),all=props.getProperties();
    Object.keys(all).forEach(function(k){if(k.indexOf('GB_ARRIVAL_')===0){try{var j=JSON.parse(all[k]);if(j.done&&now-j.at>7*86400000)props.deleteProperty(k);}catch(_){}}});
    props.setProperty(key,JSON.stringify({signature:signature,item:plan.item,at:now,done:false}));
    var dest=gbSheet_('arrived'),start=GB.FIRST_ROW,n=plan.entries.length;
    dest.insertRowsBefore(start,n);
    var target=dest.getRange(start,1,n,GB.LAST_COL);
    dest.getRange(start+n,1,1,GB.LAST_COL).copyTo(target,SpreadsheetApp.CopyPasteType.PASTE_FORMAT,false);
    target.clearDataValidations();
    target.setValues(plan.entries.map(function(e){var v=Array(GB.LAST_COL).fill('');v[0]=false;v[4]=e.qty;v[5]=e.price;v[12]=e.subtotal;return v;}));
    var rich=function(t){return SpreadsheetApp.newRichTextValue().setText(t).build();};
    dest.getRange(start,2,n,3).setRichTextValues(plan.entries.map(function(e){var note=e.note.replace(/^未到貨[，,、；;\s]*/,'');return [rich(note),rich(e.name),rich(plan.item)];}));
    dest.getRange(start,14,n,1).setRichTextValues(plan.entries.map(function(e){return [rich(e.photo)];}));
    dest.getRange(start,1,n,1).insertCheckboxes();
    for(var k=0;k<n;k++)dest.getRange(start+k,1,1,dest.getMaxColumns()).addDeveloperMetadata('GB_CREATE_ID',Utilities.getUuid());
    SpreadsheetApp.flush();
    // 全部目的列建立後，才移除來源中的所選商品；其他品項壓回 D/G/J 並保留原備註。
    var source=gbSheet_('notArrived');
    updates.forEach(function(u){
      if(!u.remaining.length){source.getRange(u.row,1,1,13).clearContent();return;}
      var values=Array(9).fill(''),sum=0;
      u.remaining.forEach(function(e,i){values[i*3]=/^[=+\-@]/.test(e.item)?"'"+e.item:e.item;values[i*3+1]=e.qty;values[i*3+2]=e.price;sum+=e.qty*e.price;});
      source.getRange(u.row,4,1,9).setValues([values]);source.getRange(u.row,13).setValue(sum);
    });
    SpreadsheetApp.flush();
    var receipt={id:b.requestId,item:plan.item,count:n,qty:plan.entries.reduce(function(s,e){return s+e.qty;},0),total:plan.entries.reduce(function(s,e){return s+e.subtotal;},0)};
    gbLog_(b.actor,'arrived',{row:start,name:'共 '+n+' 筆',item:plan.item},{checked:'未到貨',note:''},{checked:'已到貨待取',note:'搬移 '+b.requestId+'；共 '+receipt.qty+' 份／$'+receipt.total});
    props.setProperty(key,JSON.stringify({signature:signature,item:plan.item,at:now,done:true,receipt:receipt}));
    try{CacheService.getScriptCache().remove('GB_PRODUCT_NAMES_V1'); CacheService.getScriptCache().remove('GB_PRODUCT_NAMES_V1_PENDING');}catch(_){}
    return {ok:true,receipt:receipt};
  } finally {lock.releaseLock();}
}

/** 同一 requestId 重試只回傳原列；metadata 跟著列移動，避免網路逾時後重複登記。 */
function gbCreate_(b) {
  var tab = String(b.tab || ''), name = gbText_(b.name).replace(/^[@＠\s]+/, ''),
      item = gbText_(b.item), note = gbText_(b.note), id = String(b.requestId || '');
  if (!GB.TABS[tab]) return { ok: false, code: 'BAD_TAB', error: '不明的分頁' };
  if (!name || name.length > 60 || !item || item.length > 200 || note.length > GB.MAX_NOTE ||
      /[\r\n\t\u001f]/.test(name + item + note) || note === '公告' ||
      typeof b.qty !== 'number' || !Number.isInteger(b.qty) || b.qty < 1 || b.qty > 9999 ||
      typeof b.price !== 'number' || !Number.isInteger(b.price) || b.price < 0 || b.price > 1000000 ||
      !/^[a-f0-9-]{36}$/i.test(id))
    return { ok: false, code: 'BAD_CREATE', error: '請確認客戶名稱、品項、數量及單價格式' };
  name = '@' + name;
  if (!note && tab === 'notArrived') note = '未到貨';
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, code: 'BUSY', error: '試算表忙碌中，請稍後再試' };
  try {
    var sheet = gbSheet_(tab);
    var prior = sheet.createDeveloperMetadataFinder().withKey('GB_CREATE_ID').withValue(id).find();
    if (prior.length) {
      var old = gbReadRow_(sheet, tab, prior[0].getLocation().getRow().getRow());
      // 已完成的操作可安全重試；若寫入中斷，不另外新增，交由店主確認原列。
      if (old.name === name && old.item === item && Number(old.qty.replace(/,/g, '')) === b.qty &&
          Number(old.price.replace(/[^\d.-]/g, '')) === b.price)
        return { ok: true, row: old };
      return { ok: false, code: 'CONFLICT', error: '這次新增已有紀錄，請先查詢客戶並確認試算表內容' };
    }
    // 放在標題列下方，與原表查詢順序一致。只複製格式，不複製其他客戶的值、連結或公式。
    sheet.insertRowsBefore(GB.FIRST_ROW, 1);
    var row = GB.FIRST_ROW, rg = sheet.getRange(row, 1, 1, GB.LAST_COL);
    sheet.getRange(row + 1, 1, 1, GB.LAST_COL).copyTo(rg, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    sheet.getRange(row, 1, 1, sheet.getMaxColumns()).addDeveloperMetadata('GB_CREATE_ID', id);
    rg.clearDataValidations();
    var values = Array(GB.LAST_COL).fill('');
    if (tab === 'arrived') values[0] = false;
    values[GB.COL.QTY - 1] = b.qty;
    values[GB.COL.PRICE - 1] = b.price;
    values[GB.COL.SUBTOTAL - 1] = '=E' + row + '*F' + row + '+H' + row + '*I' + row + '+K' + row + '*L' + row;
    rg.setValues([values]);
    // RichText 寫入純文字，商品或備註即使以「=」開頭也不會成為公式。
    [[GB.COL.NOTE, note], [GB.COL.NAME, name], [GB.COL.ITEM, item]].forEach(function (v) {
      sheet.getRange(row, v[0]).setRichTextValue(SpreadsheetApp.newRichTextValue().setText(v[1]).build());
    });
    if (tab === 'arrived') sheet.getRange(row, GB.COL.CHECK).insertCheckboxes();
    sheet.getRange(row, GB.COL.QTY).setNumberFormat('0');
    sheet.getRange(row, GB.COL.PRICE).setNumberFormat('"$"#,##0');
    sheet.getRange(row, GB.COL.SUBTOTAL).setNumberFormat('"$"#,##0');
    SpreadsheetApp.flush();
    try { CacheService.getScriptCache().remove('GB_PRODUCT_NAMES_V1'); CacheService.getScriptCache().remove('GB_PRODUCT_NAMES_V1_PENDING'); } catch (_) {}
    var after = gbReadRow_(sheet, tab, row);
    gbLog_(b.actor, tab, after, { checked: '新增', note: '' }, { checked: after.checked, note: after.note });
    return { ok: true, row: after };
  } finally { lock.releaseLock(); }
}

// ===== 修改 =====
/** 一次確認本次取貨；部分數量拆成已取與剩餘兩筆。先核對全部，再開始寫入。
 * journal 在寫入前落盤；不確定完成的請求禁止盲目重跑，避免重複拆單。
 */
function gbCheckout_(b) {
  if (!/^[a-f0-9-]{36}$/i.test(String(b.requestId || '')) || !Array.isArray(b.items) || !b.items.length || b.items.length > 30)
    return { ok: false, code: 'BAD_CHECKOUT', error: '每次請選擇 1～30 筆取貨品項' };
  var signature = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify({ items: b.items, total: b.total }))), props = PropertiesService.getScriptProperties(), key = 'GB_CHECKOUT_' + b.requestId;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, code: 'BUSY', error: '試算表忙碌中，請稍後再試' };
  try {
    var old = JSON.parse(props.getProperty(key) || 'null');
    if (old) {
      if (old.signature !== signature) return { ok: false, code: 'BAD_CHECKOUT', error: '這次結算內容已變動，請重新查詢核對' };
      if (old.done) return { ok: true, receipt: old.receipt };
      return { ok: false, code: 'REVIEW_CHECKOUT', error: '這次結算曾中斷，請先查詢已取貨及剩餘數量、核對試算表，勿重複結算。識別：' + b.requestId };
    }
    var sheet = gbSheet_('arrived'), plan = [], seen = {}, customer = '', total = 0;
    for (var i = 0; i < b.items.length; i++) {
      var item = b.items[i];
      if (!Number.isInteger(item.row) || item.row < 2 || item.row > sheet.getMaxRows() || typeof item.fp !== 'string' || !Number.isInteger(item.qty) || item.qty < 1)
        return { ok: false, code: 'BAD_CHECKOUT', error: '取貨數量或列識別不正確，請重新查詢' };
      var cur = gbReadRow_(sheet, 'arrived', item.row);
      if (cur.fp !== item.fp) {
        var matches = gbReadRows_(sheet, 'arrived', gbFindRows_(sheet, item.fp.split('\u001f')[0], true)).filter(function (r) { return r.fp === item.fp; });
        if (matches.length !== 1) return { ok: false, code: 'ROW_MOVED', error: '品項位置或內容已變動，請重新查詢後結算' };
        cur = matches[0];
      }
      if (seen[cur.row] || cur.checked || !cur.canTick || cur.note !== item.note || cur.subtotal !== item.subtotal || (customer && customer !== cur.name))
        return { ok: false, code: 'BAD_CHECKOUT', error: '取貨狀態、備註或金額已變動，請重新查詢核對後結算' };
      seen[cur.row] = true; customer = cur.name;
      var qty = Number(cur.qty.replace(/[$,\s]/g, '')), price = Number(cur.price.replace(/[$,\s]/g, '')), subtotal = Number(cur.subtotal.replace(/[$,\s]/g, ''));
      if (!cur.subtotal || !Number.isInteger(qty) || qty < 1 || item.qty > qty || !Number.isFinite(subtotal) || !Number.isFinite(price))
        return { ok: false, code: 'BAD_CHECKOUT', error: cur.item + ' 的數量或 M 欄小計異常，請先核對試算表' };
      if (item.qty < qty && (price < 0 || subtotal !== qty * price))
        return { ok: false, code: 'BAD_CHECKOUT', error: cur.item + ' 含特殊金額，請整筆取貨或先核對試算表，不能直接按數量拆分' };
      var amount = item.qty === qty ? subtotal : item.qty * price;
      plan.push({ cur: cur, qty: item.qty, available: qty, price: price, amount: amount }); total += amount;
    }
    if (total !== b.total) return { ok: false, code: 'BAD_CHECKOUT', error: '本次金額與試算表不符，請重新查詢後確認' };
    // 只保留最近 7 天已完成的防重送紀錄；未完成的紀錄持續保留供查核。
    var all = props.getProperties(), now = Date.now();
    Object.keys(all).forEach(function (k) { if (k.indexOf('GB_CHECKOUT_') === 0) { try { var j = JSON.parse(all[k]); if (j.done && now - j.at > 7 * 86400000) props.deleteProperty(k); } catch (_) {} } });
    props.setProperty(key, JSON.stringify({ signature: signature, at: now, done: false }));
    var time = Utilities.formatDate(new Date(), GB.TZ, 'yyyy/MM/dd HH:mm');
    // 從下往上插入，尚未處理的原列號不受影響。
    plan.sort(function (a, b) { return b.cur.row - a.cur.row; });
    plan.forEach(function (p) {
      var row = p.cur.row;
      if (p.qty < p.available) {
        sheet.insertRowsAfter(row, 1);
        var rg = sheet.getRange(row + 1, 1, 1, GB.LAST_COL);
        sheet.getRange(row, 1, 1, GB.LAST_COL).copyTo(rg, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
        rg.clearDataValidations();
        var values = Array(GB.LAST_COL).fill(''); values[0] = true; values[4] = p.qty; values[5] = p.price; values[12] = p.amount;
        rg.setValues([values]);
        [[2,p.cur.note],[3,p.cur.name],[4,p.cur.item],[14,p.cur.photo],[16,time]].forEach(function (v) {
          sheet.getRange(row + 1, v[0]).setRichTextValue(SpreadsheetApp.newRichTextValue().setText(v[1]).build());
        });
        sheet.getRange(row + 1, 1).insertCheckboxes().setValue(true);
        sheet.getRange(row + 1, 1, 1, sheet.getMaxColumns()).addDeveloperMetadata('GB_CREATE_ID', Utilities.getUuid());
        sheet.getRange(row, 5).setValue(p.available - p.qty);
        sheet.getRange(row, 13).setValue((p.available - p.qty) * p.price);
      } else {
        sheet.getRange(row, 1).setValue(true); sheet.getRange(row, 16).setValue(time);
      }
      gbLog_(b.actor, 'arrived', p.cur, {checked: false, note: p.cur.note}, {checked: true, note: '本次取 ' + p.qty + '／原數量 ' + p.available + '；金額 $' + p.amount + '；結算 ' + b.requestId});
    });
    SpreadsheetApp.flush();
    var receipt = { id: b.requestId, name: customer, total: total, count: plan.length, pickedAt: time };
    props.setProperty(key, JSON.stringify({ signature: signature, at: now, done: true, receipt: receipt }));
    return { ok: true, receipt: receipt };
  } finally { lock.releaseLock(); }
}

/**
 * body: { tab, row, fp, expect:{checked,note}, set:{checked?,note?}, actor }
 * 先在原列號驗指紋；不符時只在「整欄姓名相同且指紋完全相同、且唯一」的情況下改用新列號，否則拒絕。
 */
function gbUpdate_(b) {
  var tab = String(b.tab || '');
  if (!GB.TABS[tab]) return { ok: false, code: 'BAD_TAB', error: '不明的分頁' };
  var rowNo = Number(b.row), fp = String(b.fp || ''), set = b.set || {}, expect = b.expect || {};
  if (!(rowNo >= GB.FIRST_ROW) || !fp) return { ok: false, code: 'BAD_ROW', error: '缺少列資訊，請重新查詢' };
  var wantCheck = typeof set.checked === 'boolean', wantNote = typeof set.note === 'string';
  if (!wantCheck && !wantNote) return { ok: false, code: 'NOTHING', error: '沒有要修改的內容' };
  var note = null;
  if (wantNote) {
    note = String(set.note).replace(/[\r\n\t]+/g, ' ').trim();
    if (note.length > GB.MAX_NOTE) return { ok: false, code: 'BAD_NOTE', error: '備註過長（上限 ' + GB.MAX_NOTE + ' 字）' };
    if (note === '公告') return { ok: false, code: 'BAD_NOTE', error: '「公告」是顧客查詢頁的跑馬燈用詞，請直接在試算表設定' };
    if (/^[=+\-@]/.test(note)) note = ' ' + note;   // 避免被當成公式
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, code: 'BUSY', error: '試算表忙碌中，請稍後再試' };
  try {
    var sheet = gbSheet_(tab), cfg = GB.TABS[tab];
    var cur = rowNo <= sheet.getMaxRows() ? gbReadRow_(sheet, tab, rowNo) : null;
    if (!cur || cur.fp !== fp) {
      // 列可能被排序或插入／刪除：找同客戶、同指紋、且唯一的列
      var name = fp.split('\u001f')[0], hits = [];
      if (name) gbFindRows_(sheet, name, true).forEach(function (n) {
        var r = gbReadRow_(sheet, tab, n);
        if (r.fp === fp) hits.push(r);
      });
      if (hits.length !== 1) return { ok: false, code: 'ROW_MOVED', error: '試算表內容已變動，找不到唯一對應的那一列，請重新查詢後再操作' };
      cur = hits[0];
    }
    // 樂觀鎖：畫面上看到的值要和試算表目前一致
    if (wantCheck && typeof expect.checked === 'boolean' && cur.checked !== expect.checked)
      return { ok: false, code: 'CONFLICT', error: '這筆的勾選狀態剛被別人改過，已更新為最新狀態', row: cur };
    if (wantNote && typeof expect.note === 'string' && cur.note !== gbText_(expect.note))
      return { ok: false, code: 'CONFLICT', error: '這筆的備註剛被別人改過，已更新為最新狀態', row: cur };
    if (wantCheck && !cur.canTick) return { ok: false, code: 'NO_CHECKBOX', error: '這一列沒有勾選方塊（預購中品項請等到貨後在「已到貨」勾選）', row: cur };

    var c = GB.COL, before = { checked: cur.checked, note: cur.note };
    if (wantNote && note !== cur.note) sheet.getRange(cur.row, c.NOTE).setValue(note);
    if (wantCheck && set.checked !== cur.checked) {
      sheet.getRange(cur.row, c.CHECK).setValue(set.checked);
      // 程式寫入不會觸發試算表原本的 onEdit，所以這裡自己補上取貨時間（與顧客查詢頁的「最近已取貨」相容）
      if (cfg.pickupCol) {
        var cell = sheet.getRange(cur.row, cfg.pickupCol);
        if (set.checked) cell.setValue(Utilities.formatDate(new Date(), GB.TZ, 'yyyy/MM/dd HH:mm'));
        else cell.clearContent();
      }
    }
    SpreadsheetApp.flush();
    var after = gbReadRow_(sheet, tab, cur.row);
    gbLog_(b.actor, tab, cur, before, { checked: after.checked, note: after.note });
    return { ok: true, row: after };
  } finally {
    lock.releaseLock();
  }
}

/** 寫一筆紀錄到「團購查詢紀錄」分頁（沒有就建立）。紀錄失敗不影響主要動作。 */
function gbLog_(actor, tab, cur, before, after) {
  try {
    var ss = SpreadsheetApp.openById(GB.SPREADSHEET_ID), sh = ss.getSheetByName(GB.LOG_SHEET);
    if (!sh) {
      sh = ss.insertSheet(GB.LOG_SHEET);
      sh.appendRow(['時間', '操作人', '分頁', '列', '客戶', '品項', '勾選（前→後）', '備註（前→後）']);
      sh.setFrozenRows(1);
    }
    sh.appendRow([
      Utilities.formatDate(new Date(), GB.TZ, 'yyyy/MM/dd HH:mm:ss'), String(actor || '').slice(0, 60),
      GB.TABS[tab].label, cur.row, cur.name, cur.item,
      before.checked + ' → ' + after.checked, before.note + ' → ' + after.note
    ].map(function (v) { return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v; }));
  } catch (err) { console.error('log failed: ' + err); }
}
