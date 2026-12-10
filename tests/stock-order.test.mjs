import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
const context = vm.createContext({});
vm.runInContext(readFileSync(new URL('../web/public/group-buy/stock-order.js', import.meta.url), 'utf8'), context);
const {integer, catalog, reconcile, order} = context.AnxingStockOrder;
const row = (name, stock, price, note = '釋出', picked = '') => [picked,note,'',name,stock,price];
const rows = [[], row('鯖魚一夜干','1','55'), row('拐杖糖','4','109')];
test('strict positive stock and price; malformed values are never partially priced', () => {
    assert.equal(integer('NT$1,200', true), 1200);
    for (const value of ['99abc','-1','0','1.5','1,2','9007199254740992']) assert.equal(integer(value, true), null);
});
test('only released uncollected stock, duplicate names/prices combined', () => {
    const items = catalog([[], row('魚', '2', '100'), row('魚 ', '3', '$100'), row('魚','1','120'), row('已領','8','1','多','TRUE'), row('公告','1','1','公告'), row('預購','1','1','未到貨')]);
    assert.equal(items.length, 2); assert.equal(items[0].stock, 5); assert.equal(items[1].price, 120);
});
test('multiple products have exact subtotals, total, nickname and official message encoding', () => {
    const items = catalog(rows), quantities = new Map([[items[0].key,1],[items[1].key,2]]);
    const share = order(items, quantities, '  ＠小明 🦐  ');
    assert.equal(share.count, 3); assert.equal(share.total, 273);
    assert.match(share.text, /群組暱稱：@小明 🦐/);
    assert.match(share.text, /拐杖糖 × 2（單價 NT\$109，小計 NT\$218）/);
    assert.equal(decodeURIComponent(share.url.split('/?')[1]), share.text);
    assert.ok(share.url.startsWith('https://line.me/R/oaMessage/%40348vbpnv/?'));
    for (const nickname of ['', '@', '小明\n假冒明細']) assert.throws(() => order(items, quantities, nickname));
    assert.throws(() => order(items, new Map(), '小明'));
    assert.throws(() => order(items, new Map([[items[0].key,2]]), '小明'));
});
test('refresh clamps stock, drops changed prices, survives row reordering', () => {
    const items = catalog(rows), quantities = new Map([[items[0].key,1],[items[1].key,4]]);
    const changed = reconcile(catalog([[],row('拐杖糖','2','109'),row('鯖魚一夜干','1','65')]), quantities);
    assert.equal(changed.changed, true); assert.equal(changed.quantities.size, 1);
    assert.equal(changed.quantities.get(items[1].key), 2);
    assert.equal(reconcile(catalog([rows[0],rows[2],rows[1]]),quantities).changed, false);
    assert.equal(reconcile(catalog([[]]),quantities).quantities.size, 0);
});
