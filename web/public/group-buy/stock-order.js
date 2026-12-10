/* Shared by the stock iframe and deterministic pricing tests. No order is sent here. */
(() => {
    const money = value => 'NT$' + value.toLocaleString('zh-TW');
    const norm = value => String(value || '').normalize('NFKC').replace(/\s+/g, '');
    function integer(value, currency = false) {
        let text = String(value ?? '').normalize('NFKC').trim();
        if (currency) text = text.replace(/^(?:NT\$|\$)/i, '').replace(/元$/, '').trim();
        if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) return null;
        const n = Number(text.replace(/,/g, ''));
        return Number.isSafeInteger(n) && n > 0 ? n : null;
    }
    function catalog(rows) {
        const items = new Map();
        for (const row of rows.slice(1)) {
            const name = String(row[3] || '').trim(), note = String(row[1] || '').trim();
            if (!name || note === '公告' || !/釋出|多/.test(note) || String(row[0] || '').trim().toUpperCase() === 'TRUE') continue;
            const stock = integer(row[4]), price = integer(row[5], true);
            const key = JSON.stringify([norm(name), price]);
            const old = items.get(key);
            if (old && old.stock !== null && stock !== null) {
                old.stock = Number.isSafeInteger(old.stock + stock) ? old.stock + stock : null;
            } else if (old) old.stock = null;
            else items.set(key, {key, name, stock, price, rawStock: row[4] || '', rawPrice: row[5] || '', photo: row[13] || ''});
        }
        return [...items.values()];
    }
    function reconcile(items, quantities) {
        const next = new Map();
        for (const item of items) {
            const qty = quantities.get(item.key) || 0;
            if (item.stock !== null && item.price !== null && qty > 0) next.set(item.key, Math.min(qty, item.stock));
        }
        return {quantities: next, changed: [...quantities].some(([key, qty]) => next.get(key) !== qty)};
    }
    function order(items, quantities, nickname) {
        const name = String(nickname || '').trim().replace(/^[@＠]+\s*/, '');
        if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('請輸入有效的群組暱稱（最多 60 字）。');
        const selected = items.filter(item => quantities.get(item.key) > 0);
        if (!selected.length) throw new Error('請先選擇商品數量。');
        let total = 0, count = 0;
        const lines = selected.map(item => {
            const qty = quantities.get(item.key), subtotal = qty * item.price;
            if (!Number.isSafeInteger(qty) || qty < 1 || item.stock === null || qty > item.stock || item.price === null || !Number.isSafeInteger(subtotal)) throw new Error('商品數量或價格已變動，請重新選擇。');
            total += subtotal; count += qty;
            return `・${item.name} × ${qty}（單價 ${money(item.price)}，小計 ${money(subtotal)}）`;
        });
        if (!Number.isSafeInteger(total) || !Number.isSafeInteger(count)) throw new Error('金額超過可計算範圍，請聯繫小編。');
        const text = ['【團購現貨登記】', `群組暱稱：@${name}`, '', ...lines, '', `共 ${count} 件，合計 ${money(total)}`, '請小編確認庫存並登記，確認後再到店取貨，謝謝！'].join('\n');
        return {text, total, count, url: 'https://line.me/R/oaMessage/%40348vbpnv/?' + encodeURIComponent(text)};
    }
    let items = [], quantities = new Map(), nickname = '', notice = '';
    let helpers, root;
    function render(rows, options) {
        helpers = options; root = document.getElementById('releasedArea');
        items = catalog(rows);
        const result = reconcile(items, quantities); quantities = result.quantities;
        if (result.changed) notice = '庫存或價格已更新，已調整所選數量；請再次確認明細。';
        const esc = helpers.escape;
        root.innerHTML = '<div class="section-header header-released">🎁 團購好康現貨專區</div>' + items.map((item, index) => {
            const img = helpers.photo(item.name, item.photo), valid = item.stock !== null && item.price !== null;
            return `<div class="card stock-card" data-stock-index="${index}">
                <div class="status-badge badge-released">好康現貨</div><div class="stock-main">
                ${img ? `<a class="stock-photo-link" href="${img}" target="_blank" rel="noopener"><img class="stock-photo" src="${img}" alt="${esc(item.name)}" loading="lazy" onerror="this.closest('a').hidden=true"></a>` : ''}
                <div class="stock-text"><div class="item-name">${esc(item.name)}</div><div class="stock-meta"><span>釋出數量：${esc(item.stock ?? item.rawStock)}</span><span class="price-right stock-price">${esc(item.price === null ? item.rawPrice : money(item.price))}</span></div></div></div>
                ${helpers.description(item.name)}
                ${valid ? `<div class="stock-pick"><div class="stock-stepper" role="group" aria-label="${esc(item.name)}數量"><button type="button" data-step="-1" aria-label="減少${esc(item.name)}">−</button><input type="number" min="0" max="${item.stock}" step="1" inputmode="numeric" value="${quantities.get(item.key) || 0}" aria-label="${esc(item.name)}數量"><button type="button" data-step="1" aria-label="增加${esc(item.name)}">＋</button></div><strong class="stock-subtotal"></strong></div>` : '<p>數量或價格請洽官方 LINE 確認。</p>'}</div>`;
        }).join('') + (items.length ? '' : '<p>目前沒有團購釋出現貨，歡迎稍後再來看看。</p>') + `
            <form id="stockOrderForm" class="stock-order" novalidate>
                <h3>團購現貨明細</h3><div id="stockSelected"></div>
                <p id="stockTotal" class="stock-total" aria-live="polite"></p>
                <label for="stockNickname">群組暱稱 <span class="stock-required">（必填）</span></label>
                <input id="stockNickname" name="nickname" autocomplete="nickname" aria-describedby="stockOrderNotice" required maxlength="61" placeholder="請填寫 LINE 群組中使用的暱稱" value="${esc(nickname)}">
                <p class="stock-help">名稱前會自動加上 @，方便小編核對。</p>
                <p id="stockOrderNotice" class="stock-notice" role="status">${esc(notice)}</p>
                <details><summary>查看將傳送的訊息</summary><pre id="stockMessage"></pre></details>
                <button class="stock-send" type="submit">帶入官方 LINE 訊息</button>
                <button class="stock-copy" type="button" id="stockCopy">複製訂購明細</button>
                <p class="stock-help">開啟 LINE 後，請再按「傳送」。庫存以小編確認為準，確認登記後再到店取貨。</p>
            </form><div class="released-warning">遊戲優惠券限店內商品使用，團購不可折抵，也不計入滿額門檻。</div>`;
        root.onclick = event => {
            const button = event.target.closest('[data-step]'); if (!button) return;
            const card = button.closest('[data-stock-index]'), item = items[Number(card.dataset.stockIndex)];
            setQuantity(item, (quantities.get(item.key) || 0) + Number(button.dataset.step));
        };
        root.oninput = root.onchange = event => {
            const card = event.target.closest('[data-stock-index]');
            if (card && event.target.matches('input')) setQuantity(items[Number(card.dataset.stockIndex)], Number(event.target.value));
        };
        document.getElementById('stockNickname').oninput = event => {nickname = event.target.value; say(''); update();};
        document.getElementById('stockOrderForm').onsubmit = async event => {
            event.preventDefault();
            const share = validate(); if (!share) return;
            if (helpers.stale()) {
                say('正在更新庫存，更新後請確認明細並再次點選傳送。');
                if (await helpers.refresh()) {notice = '庫存已更新，請確認明細並再次點選傳送。'; render(helpers.rows(), helpers);}
                else say('庫存更新失敗，請重新整理後再試。');
                return;
            }
            // Long orders must be copied in full, never silently truncated by a URL handler.
            if (share.url.length > 2000) {say('明細較長，請先「複製訂購明細」，再貼到官方 LINE。'); return;}
            const link = document.createElement('a'); link.href = share.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.click();
            say('已開啟官方 LINE，請確認明細後按「傳送」，再等小編確認登記。');
        };
        document.getElementById('stockCopy').onclick = async () => {
            const share = validate(); if (!share) return;
            if (helpers.stale()) {
                say('正在更新庫存，更新後請確認明細並再次複製。');
                if (await helpers.refresh()) {notice = '庫存已更新，請確認明細並再次複製。'; render(helpers.rows(), helpers);}
                else say('庫存更新失敗，請重新整理後再試。');
                return;
            }
            try {await navigator.clipboard.writeText(share.text); say('已複製完整明細，請開啟官方 LINE 並貼上傳送。');}
            catch {say('無法自動複製，請展開訊息並手動選取複製。');}
        };
        update();
    }
    function say(text) {notice = text; document.getElementById('stockOrderNotice').textContent = text;}
    function validate() {
        try {return order(items, quantities, nickname);}
        catch (error) {say(error.message); if (!nickname.trim().replace(/^[@＠]+\s*/, '')) document.getElementById('stockNickname').focus(); return null;}
    }
    function setQuantity(item, value) {
        const qty = Number.isSafeInteger(value) ? Math.max(0, Math.min(item.stock, value)) : 0;
        if (qty) quantities.set(item.key, qty); else quantities.delete(item.key);
        update();
    }
    function update() {
        let total = 0, count = 0;
        root.querySelectorAll('[data-stock-index]').forEach(card => {
            const item = items[Number(card.dataset.stockIndex)], qty = quantities.get(item.key) || 0;
            const input = card.querySelector('input'); if (!input) return;
            input.value = qty; card.querySelector('[data-step="-1"]').disabled = qty === 0;
            card.querySelector('[data-step="1"]').disabled = qty >= item.stock;
            card.querySelector('.stock-subtotal').textContent = '小計 ' + money(qty * item.price);
            total += qty * item.price; count += qty;
        });
        document.getElementById('stockSelected').textContent = items.filter(i => quantities.get(i.key)).map(i => `${i.name} × ${quantities.get(i.key)}　${money(i.price * quantities.get(i.key))}`).join('\n') || '尚未選擇商品，請在上方調整數量。';
        document.getElementById('stockTotal').textContent = `共 ${count} 件，合計 ${money(total)}`;
        let share; try {share = order(items, quantities, nickname);} catch {}
        document.getElementById('stockMessage').textContent = share ? share.text : '請先選擇商品並填寫群組暱稱，即可預覽完整訊息。';
        const send = root.querySelector('.stock-send'); send.disabled = count === 0;
        send.textContent = share && share.url.length > 2000 ? '明細較長，請複製後開啟官方 LINE' : '帶入官方 LINE 訊息';
        if (!root.querySelector('.stock-official')) {
            const link = document.createElement('a'); link.className = 'stock-official'; link.href = 'https://page.line.me/348vbpnv'; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = '開啟官方 LINE ↗'; send.after(link);
        }
    }
    globalThis.AnxingStockOrder = {integer, catalog, reconcile, order, render};
})();
