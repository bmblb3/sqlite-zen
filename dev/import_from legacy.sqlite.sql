BEGIN;

CREATE TEMPORARY TABLE a AS
WITH src AS (
    SELECT
        e.id                                                            AS entry_id,
        CAST(json_extract(e.metadata, '$.account')          AS INTEGER) AS account_id,
        CAST(json_extract(e.metadata, '$.opposing_account') AS INTEGER) AS opposing_account_id,
             json_extract(e.metadata, '$.date')                         AS date,
             json_extract(e.metadata, '$.amount')                       AS amount,
             json_extract(e.metadata, '$.opposing_amount')              AS opposing_amount,
        CAST(json_extract(e.metadata, '$.category')         AS INTEGER) AS category_id,
             json_extract(e.metadata, '$.external_ref')                 AS external_id,
        NULLIF(trim(e.text, ' ' || char(9,10,13)), '')                  AS description
    FROM entries e
    WHERE json_extract(e.metadata, '$.type') = 'money_transaction'
),
sides AS (
    -- side 1: account's perspective
    SELECT
      1 AS side,
           entry_id,
           account_id,
           opposing_account_id AS other_account_id,
           date,
           amount,
           category_id, external_id, description
    FROM src

    UNION ALL

    -- side 2: opposing account's perspective, sign opposite to amount
    SELECT
      2 AS side,
           entry_id,
           opposing_account_id,
           account_id,
           date,
           CASE WHEN amount < 0 THEN 1 ELSE -1 END * ABS(COALESCE(opposing_amount, amount)),
           category_id, external_id, description
    FROM src
    WHERE opposing_account_id IS NOT NULL
),
named AS (
    SELECT
      s.*,
      COALESCE(NULLIF(trim(o.text, ' ' || char(9,10,13)), ''), '#' || s.other_account_id) AS other_name
    FROM sides s
    LEFT JOIN entries o ON o.id = s.other_account_id
)
SELECT
    side,
    entry_id,
    account_id,
    other_account_id,
    date,
    amount,
    CASE
        WHEN other_account_id IN (SELECT id FROM account)
            THEN (SELECT id FROM category WHERE name = 'Transfer')
        ELSE category_id
    END AS category_id,
    external_id,
    NULLIF(trim(
        CASE
            WHEN other_account_id IS NULL THEN description
            WHEN side = 1 THEN other_name || COALESCE(' | ' || description, '')
            ELSE               COALESCE(description || ' | ', '') || other_name
        END,
        ' ' || char(9,10,13)), '') AS description
FROM named
WHERE account_id IN (SELECT id FROM account);   -- drop external accounts


DELETE FROM txn;   -- only if txn holds nothing but this import

INSERT INTO txn (account_id, at, utc_offset, amount, description, category_id, external_id)
SELECT
    account_id,
    CAST(strftime('%s', date) AS INTEGER),
    0,
    amount,
    description,
    category_id,
    NULLIF(trim(external_id, ' ' || char(9,10,13)), '')
FROM a;

-- COMMIT;
