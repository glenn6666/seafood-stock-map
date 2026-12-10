-- 帳號管理：刪除帳號改用「軟刪除」，保留訂單、記帳、紀錄等以帳號名稱留下的歷史。
-- 只新增欄位；既有帳號 deleted_at 皆為 NULL（未刪除）。
ALTER TABLE users ADD COLUMN deleted_at text;
