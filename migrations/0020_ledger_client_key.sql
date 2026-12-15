-- 記帳冪等鍵：手動新增可帶 clientKey，同一個 key 只會有一筆（供記帳代理人重送不重複）。
-- 只新增欄位與索引；既有資料 client_key 皆為 NULL，不受影響。
ALTER TABLE ledger_entries ADD COLUMN client_key text;
CREATE UNIQUE INDEX IF NOT EXISTS ledger_entries_client_key ON ledger_entries(client_key) WHERE client_key IS NOT NULL;
