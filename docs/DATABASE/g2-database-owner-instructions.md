# G2 — How the database owner takes the schema-only dump (beginner guide, Windows PowerShell)

**Who:** the owner of `ai_call_m1_scratch`, using their **own account that already exists**. **Nothing is created, granted or changed.** The dump contains the structure of the database (table, function and policy definitions), **no table data**.
**Status:** G2 real-source verification is PENDING until you do this and the check at the end passes. Do not use `m1s_auditor` (it cannot dump) and do not ask anyone to give it extra rights.

Note: a disposable rehearsal of this procedure (`evidence/g2_dump_identity/g2manual1`, run by the instance's own administrator on a throwaway PostgreSQL instance) passed 113/113 stages: schema-only dump byte-identical across two runs, zero TABLE DATA entries, restore clean, all 30 denial probes denied, cleanup verified. That proves the procedure, not the real source — the real dump still has to be taken by you per this document.

## Before you start
1. You need the PostgreSQL **18** command-line tools. Check: `pg_dump --version` should say `18.x`.
2. Open **Windows PowerShell** in the repository folder: `cd C:\Ai-call`.
3. Choose where the files go (outside the repository and any synced folder):
   ```
   $out = 'C:\ai-call-verify\inbox'
   New-Item -ItemType Directory -Force -Path $out | Out-Null
   ```
4. Fill in your own values (these names are only labels; the password is **never** typed here):
   ```
   $DbHost = 'localhost'      # where the database runs
   $DbPort = 5432
   $Account = 'YOUR_OWN_ACCOUNT_NAME'
   ```

## Step 1 (optional but useful): see what your account can do
Only for a read-only account (an administrator account will correctly show "FAIL" on the superuser line; that is fine, skip this step then).
```
psql -X -W -h $DbHost -p $DbPort -U $Account -d ai_call_m1_scratch --csv -v ON_ERROR_STOP=1 -v expected_user=$Account -v expected_database=ai_call_m1_scratch -f database/verification/g2_real_schema_only/preflight_privileges.sql | Out-File -Encoding utf8 "$out\preflight_output.csv"
```
PowerShell asks `Password:`. Type your password there. It reads only the structure, never table rows.

## Step 2: take the dump
```
pg_dump -W -h $DbHost -p $DbPort -U $Account -d ai_call_m1_scratch --schema-only -Fc --no-owner --no-acl --lock-wait-timeout=10s -f "$out\scratch_schema.dump"
```
- `--schema-only`: **no data**. `-Fc`: a compact file. `--no-owner --no-acl`: leaves out "who owns / who may" commands (the file still records each object's owner, which we compare).
- It briefly locks tables to read their definitions and **changes nothing**. If it prints an error, **stop**, delete `scratch_schema.dump` if it exists (a failed dump can leave a partial file) and send the exact message.

## Step 3: check and fingerprint the file
```
(Get-FileHash -Algorithm SHA256 "$out\scratch_schema.dump").Hash.ToLower()
pg_restore --list "$out\scratch_schema.dump" | Select-String 'dbname|Dumped from|TABLE DATA'
```
Write down the long hash. The second command must show `dbname: ai_call_m1_scratch`, a `Dumped from database version: 18.x` line and **no line containing `TABLE DATA`**. If you see `TABLE DATA`, stop and tell us.

## Step 4: send it safely
1. Put the dump in an **encrypted** archive (for example 7-Zip with AES-256 and "encrypt file names").
2. Send the archive; send its **passphrase through a different channel** (a call or a separate secure message), and send the **hash from Step 3 in a third, separate message**.
3. **Never** send your database password, a connection string or a screenshot showing them. Never put the files in the repository.
4. Or run the check yourself (Step 5) and send only the result folder.

## Step 5: validate it in a throwaway database (offline, safe)
Needs Docker running. This restores the file into a **brand-new temporary container**, never into any real database:
```
node database/verification/g2_real_schema_only/validate_schema_dump.mjs --dump "$out\scratch_schema.dump" --sha256 PASTE_THE_HASH_FROM_STEP_3 --account $Account --operator "YOUR NAME AND ROLE" --preflight "$out\preflight_output.csv"
```
(Leave out `--preflight ...` if you skipped Step 1; the result then says your account's privileges were not evidenced.)
It prints a short result and saves a folder under `evidence\g2_real_schema_only\`. `"complete": true` means the file is intact, has no data and restores cleanly; the file `comparison.json` in that folder lists any object that differs from the practice baseline (for example a different owner) for a person to judge.

## Stop and ask if
Any command shows an error, the account is refused, the hash differs, `TABLE DATA` appears, or anything asks you to change a permission. **Do not change any permission or switch to another account to get past a problem.**

## After you finish
Send us: the SHA-256 (Step 3), whether the checks in Step 3 looked as described, and the validator result folder (or the encrypted dump + passphrase). G2 is marked complete only after the validator reports `complete: true` and the owner's comparison review is recorded.
