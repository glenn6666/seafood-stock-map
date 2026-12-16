// 試算表日期欄異常（多/少一碼）的匯入解析：已知錯誤依本人確認的日期，hash 與 D1 修正後一致。不需 worker。
import assert from "node:assert/strict";
import {parseLedgerWorkbook,entryKey,DATE_FIXES} from "../web/src/lib/ledger-shared.ts";
const blank=Array(28).fill("");
const mk=(seq,raw,cat,item,price,formula)=>{const r=blank.slice();r[0]=seq;r[1]=cat+" "+item;r[2]=raw;r[4]=cat;r[5]=item;r[7]=1;r[8]=price;r[12]=price;r[13]=-price;r[22]=formula;r[26]="支出";return r};
const wb={"每日收支紀錄":[blank,blank,
 mk(1078,"2025021","團購支出","龍龍",28400,"2025/02/1"),
 mk(1079,"2025022","團購支出","右右",55000,"2025/02/2"),
 mk(1397,"202506015","店面支出","其他",1200,"2025/06/01"),
 mk(1400,"202506019","團購支出","龍龍",3452,"2025/06/01"),
 mk(2,"20250219","團購支出","龍龍",10740,"2025/02/19"),
 mk(3,"2025031","店面支出","水費",100,"2025/03/1")]};
const out=parseLedgerWorkbook(wb);
const byItem=(i)=>out.entries.find(e=>e.item===i&&e.category!==undefined);
assert.deepEqual(out.entries.map(e=>e.date),["2025-02-21","2025-02-22","2025-06-15","2025-06-19","2025-02-19","2025-03-01"]);
assert.deepEqual(out.entries.map(e=>e.rawDate),["2025021","2025022","202506015","202506019","20250219","2025031"],"raw_date 維持試算表原文");
// 與 D1 修正後的 hash 用的鍵一致（日期為修正後日期）
assert.equal(entryKey(out.entries[0]),"2025-02-21|團購支出|龍龍|1|28400||");
assert.equal(Object.keys(DATE_FIXES).length,4);
// 未知的異常日期：不猜測，仍沿用「年月日」欄，但一定要有警告
const dw=out.warnings.filter(x=>x.includes("日期欄不是 8 碼"));assert.equal(dw.length,1,out.warnings.join(";"));assert.ok(dw[0].includes("2025031"));
console.log("✅ ledger-dates 4 項日期修正 + 未知異常警告");
