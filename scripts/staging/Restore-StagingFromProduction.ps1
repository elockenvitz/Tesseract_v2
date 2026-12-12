#Requires -Version 5.1
<#
.SYNOPSIS
  Rebuilds staging's `public` schema from production's STRUCTURE ONLY, in
  seven individually-run steps, with no production data and no credential
  ever reaching a command line, a log or a file.

.DESCRIPTION
  Staging (pdajkwtrrjcqnjsyvyqt) was measured on 2026-12-12 as pre-remediation
  rather than merely stale: 101 unconditional RLS policies against production's
  22, `organization_id` absent from 20 tenant tables, 20 tables and 69 columns
  missing, and no migration ledger at all. The repository cannot reproduce
  production either -- 830 ledger rows against 387 files, and
  `market_data_cache` exists on production with no migration that creates it.
  So the only route to a staging database that predicts production is
  production's own schema definition. Details and the measurement:
  docs/ops/staging-reconciliation-2026-12-12.md

  WHAT THIS NEVER DOES
    - It never writes to production. Production is opened read-only, for
      pg_dump --schema-only and three generator queries.
    - It never copies a table row. Step 3 asserts zero `COPY`/`INSERT`
      statements in the export and step 6 asserts staging holds zero rows.
    - It never copies a credential. Step 3 scans every artifact for JWT,
      Supabase key, Anthropic key and PEM shapes and aborts on a hit. The one
      role it creates is NOLOGIN.
    - It never puts a password in argv. Connection details are passed to psql
      and pg_dump through PGHOST/PGPORT/PGUSER/PGDATABASE/PGPASSWORD in the
      child process environment, and both tools are invoked with no connection
      arguments at all. Nothing is echoed.
    - It never creates a cron job, an Edge Function, an external integration
      or a public storage bucket. Measured on production: zero functions call
      net.http_*, zero foreign servers, and all seven buckets are private.
      The storage generator REFUSES to run if production ever has a public
      bucket.

.PARAMETER Step
  1  Verify identity          read-only, both projects. Refuses if the target
                              is not staging, derived from the DATA and not
                              from the connection string's label.
  2  Back up staging          schema + data of `public`, plus staging's
                              auth.users triggers. Verified, hashed.
  3  Export production        schema only, plus the three sidecars that live
                              outside `public`. Data and credential scans.
  4  Review                   prints what will be applied and what will not.
                              Re-run with -IAcceptTheReview to proceed.
  5  Reset and restore        the only destructive step.
  6  Verify parity            fails on any difference except the ledger.
  7  Staging-only migrations  the six repo migrations production has not had
                              applied, which the release candidate needs.

.PARAMETER IAcceptTheReview
  Required by step 4 to record acceptance. Step 5 refuses without it.

.PARAMETER AllowPopulated
  Step 5 only. Permits the reset of a staging database that already holds
  seeded data. It cannot bypass the migration-ledger check, which is the
  check that identifies production.

.EXAMPLE
  # In YOUR terminal, not in the agent's. These two lines are the only place
  # a credential appears, and they are not echoed by the script.
  $env:TQ_PROD_DB_URL    = '<production session-pooler URI, port 5432>'
  $env:TQ_STAGING_DB_URL = '<staging session-pooler URI, port 5432>'

  .\Restore-StagingFromProduction.ps1 -Step 1
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateRange(1, 7)]
  [int]$Step,

  [switch]$IAcceptTheReview,
  [switch]$AllowPopulated,

  [string]$PgBin = $(if ($env:PGBIN) { $env:PGBIN } else { 'C:\pgsql\bin' }),
  [string]$WorkDir = $(Join-Path $HOME 'tesseract-staging-restore'),

  # Supabase requires TLS, so `require` is the default and the only value you
  # should ever pass for a real run. It exists as a parameter solely so
  # test-restore-guards.mjs can exercise the refusals against a throwaway
  # local cluster that has no certificate.
  [ValidateSet('require', 'verify-full', 'prefer', 'disable')]
  [string]$SslMode = 'require',

  # Overrides the hardcoded refs, for the same reason and no other. A real run
  # must leave these alone; the whole point of hardcoding them is that
  # "is this staging?" has an answer that a connection string cannot change.
  [string]$ProductionRef = 'wfcebeagznzgeuyysbnt',
  [string]$StagingRef = 'pdajkwtrrjcqnjsyvyqt'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# The two project refs, hardcoded. A ref is a public identifier, not a secret,
# and hardcoding them is what makes "is this really staging?" answerable.
$PROD_REF    = $ProductionRef
$STAGING_REF = $StagingRef
if ($PROD_REF -eq $STAGING_REF) { throw 'ABORT: the source and target refs are the same.' }
if ($SslMode -ne 'require') {
  Write-Warning "SslMode is '$SslMode', not 'require'. That is only valid for the guard harness, never for a Supabase project."
}

$SqlDir   = $PSScriptRoot
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Psql     = Join-Path $PgBin 'psql.exe'
$PgDump   = Join-Path $PgBin 'pg_dump.exe'

# The six repo migrations production has NOT had applied, verified by object
# existence on 2026-12-12 and not by the ledger (the ledger disagrees with the
# files by hundreds of rows, so a missing ledger row proves nothing).
$StagingOnlyMigrations = @(
  '20261210120000_calendar_oauth_state.sql'
  '20261211170000_accepted_trade_price_provenance.sql'
  '20261211190000_verified_unapplied_actions_batch.sql'
  '20261211210000_holdings_snapshot_totals_derived.sql'
  '20261212000000_corporate_action_consideration.sql'
  '20261212001000_roku_avb_identity_and_events.sql'
)

# ───────────────────────────────────────────────────────────────────────────
#  Plumbing
# ───────────────────────────────────────────────────────────────────────────

function Write-Head([string]$Text) {
  Write-Host ''
  Write-Host ('── ' + $Text + ' ' + ('─' * [Math]::Max(1, 68 - $Text.Length))) -ForegroundColor Cyan
}
function Write-Ok  ([string]$Text) { Write-Host "  ok   $Text" -ForegroundColor Green }
function Write-Note([string]$Text) { Write-Host "       $Text" -ForegroundColor DarkGray }
function Fail      ([string]$Text) { throw "ABORT: $Text" }

function Get-Target([string]$Which) {
  $varName = if ($Which -eq 'prod') { 'TQ_PROD_DB_URL' } else { 'TQ_STAGING_DB_URL' }
  $raw = [Environment]::GetEnvironmentVariable($varName)
  if ([string]::IsNullOrWhiteSpace($raw)) {
    Fail "$varName is not set. Set it in your own terminal; this script never asks for it and never prints it."
  }

  try { $u = [uri]$raw } catch { Fail "$varName is not a valid URI." }
  if ($u.Scheme -notin @('postgres', 'postgresql')) {
    Fail "$varName must be a postgresql:// URI."
  }

  $userInfo = $u.UserInfo
  if (-not $userInfo -or $userInfo -notmatch ':') {
    Fail "$varName has no user:password. Copy the full connection string, including the password."
  }
  $i    = $userInfo.IndexOf(':')
  $user = [uri]::UnescapeDataString($userInfo.Substring(0, $i))
  $pass = [uri]::UnescapeDataString($userInfo.Substring($i + 1))

  $db = $u.AbsolutePath.TrimStart('/')
  if (-not $db) { $db = 'postgres' }
  $port = if ($u.Port -gt 0) { $u.Port } else { 5432 }

  # The ref as the connection string CLAIMS it: either `postgres.<ref>` on the
  # pooler or `db.<ref>.supabase.co` direct. This is caller-supplied text, so
  # it is only half the identity check -- Test-Identity derives the other half
  # from the database's own contents.
  $claimedRef = $null
  if ($user -match '^postgres\.([a-z]{20})$')      { $claimedRef = $Matches[1] }
  elseif ($u.Host -match '^db\.([a-z]{20})\.')      { $claimedRef = $Matches[1] }

  [pscustomobject]@{
    Which      = $Which
    VarName    = $varName
    PgHost     = $u.Host
    Port       = $port
    User       = $user
    Password   = $pass
    Database   = $db
    ClaimedRef = $claimedRef
  }
}

<#
  Runs psql or pg_dump against a target with the connection supplied ENTIRELY
  through the environment, so no host, user, database or password appears in
  argv -- argv is visible to every other process on the machine and lands in
  shell history and crash dumps. Clears the variables in `finally` so a later
  command in the same session cannot inherit a connection by accident.
#>
function Invoke-Pg {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)] $Target,
    [Parameter(Mandatory)] [ValidateSet('psql', 'pg_dump')] [string]$Tool,
    [Parameter(Mandatory)] [string[]]$Arguments,
    [string]$OutFile,
    [string]$PgOptions,
    [switch]$AllowFailure
  )

  $exe = if ($Tool -eq 'psql') { $Psql } else { $PgDump }
  if (-not (Test-Path $exe)) { Fail "$exe not found. Pass -PgBin, or set PGBIN." }

  $saved = @{}
  foreach ($k in 'PGHOST','PGPORT','PGUSER','PGPASSWORD','PGDATABASE','PGSSLMODE','PGOPTIONS','PGCONNECT_TIMEOUT','PGAPPNAME') {
    $saved[$k] = [Environment]::GetEnvironmentVariable($k)
  }
  try {
    $env:PGHOST            = $Target.PgHost
    $env:PGPORT            = [string]$Target.Port
    $env:PGUSER            = $Target.User
    $env:PGPASSWORD        = $Target.Password
    $env:PGDATABASE        = $Target.Database
    $env:PGSSLMODE         = $SslMode
    $env:PGCONNECT_TIMEOUT = '30'
    $env:PGAPPNAME         = 'tq-staging-restore'
    if ($PgOptions) { $env:PGOPTIONS = $PgOptions } else { $env:PGOPTIONS = $null }

    if ($OutFile) {
      & $exe @Arguments 2>&1 | Out-File -FilePath $OutFile -Encoding utf8
    } else {
      & $exe @Arguments 2>&1 | ForEach-Object { Write-Host "       $_" }
    }
    $code = $LASTEXITCODE
  }
  finally {
    foreach ($k in $saved.Keys) {
      [Environment]::SetEnvironmentVariable($k, $saved[$k])
    }
  }

  # "Aborts on any SQL error": PowerShell's $ErrorActionPreference does not see
  # a native exit code, so every invocation is checked explicitly.
  if ($code -ne 0 -and -not $AllowFailure) {
    Fail "$Tool exited $code against $($Target.Which). Nothing further was run."
  }
  return $code
}

# One-line scalar query. -A -t -q -X: unaligned, tuples only, quiet, no psqlrc.
function Get-Scalar {
  param([Parameter(Mandatory)] $Target, [Parameter(Mandatory)] [string]$Sql)
  $tmp = Join-Path $WorkDir ('.scalar-' + [guid]::NewGuid().ToString('N') + '.txt')
  try {
    Invoke-Pg -Target $Target -Tool psql -OutFile $tmp `
      -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', $Sql) | Out-Null
    return ((Get-Content -Raw -Path $tmp) -replace '\s+$', '')
  } finally { Remove-Item -Force -ErrorAction SilentlyContinue $tmp }
}

function Marker([int]$N) {
  $names = @{ 1='01-identity'; 2='02-backup'; 3='03-export'; 4='04-review'; 5='05-restore'; 6='06-verify'; 7='07-migrations' }
  Join-Path $WorkDir ($names[$N] + '.ok')
}
function Require-Step([int]$N) {
  if (-not (Test-Path (Marker $N))) {
    Fail "step $N has not completed. Run -Step $N first. Each step records a marker in $WorkDir so the order cannot be skipped."
  }
}

<#
  Identity, derived from the database rather than from its label.

  Production carries 830 migration-ledger rows, ~305 public tables, ~961
  policies, 149 assets, 51,740 price rows and a `market_data_cache` table.
  Staging on 2026-12-12 had no `supabase_migrations` schema, 286 tables, 897
  policies, 10 assets and 0 price rows. A connection string can lie about
  which project it points at; these numbers cannot.
#>
function Test-Identity {
  param([Parameter(Mandatory)] $Target, [Parameter(Mandatory)] [ValidateSet('production','staging')] [string]$Expect)

  $expectedRef = if ($Expect -eq 'production') { $PROD_REF } else { $STAGING_REF }

  if (-not $Target.ClaimedRef) {
    Fail "$($Target.VarName) does not name a project ref. Expected a user of postgres.<ref> or a host of db.<ref>.supabase.co."
  }
  if ($Target.ClaimedRef -ne $expectedRef) {
    Fail "$($Target.VarName) claims project $($Target.ClaimedRef) but this step needs $expectedRef ($Expect)."
  }

  # Two queries, not one, because PostgreSQL resolves relation names when it
  # parses a statement: a single query counting public.assets fails outright
  # if that table does not exist, which is exactly the state staging is in
  # between 5a and 5c. Asking whether the table exists first keeps a re-run of
  # step 5 from dying with a parse error instead of a useful message.
  $probe = Get-Scalar -Target $Target -Sql @"
select concat_ws('|',
  (select count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE'),
  (select count(*) from pg_policies where schemaname='public'),
  (select count(*) from information_schema.tables where table_schema='supabase_migrations' and table_name='schema_migrations'),
  (select count(*) from information_schema.tables where table_schema='public' and table_name='market_data_cache'),
  (case when to_regclass('public.assets') is null then 0 else 1 end),
  (case when to_regclass('public.price_history_cache') is null then 0 else 1 end))
"@

  $p = $probe -split '\|'
  if ($p.Count -lt 6) { Fail "the identity probe against $($Target.Which) returned '$probe'." }
  $tables = [int]$p[0]; $policies = [int]$p[1]; $ledgerTbl = [int]$p[2]; $mdc = [int]$p[3]
  $hasAssets = [int]$p[4]; $hasPrices = [int]$p[5]

  $assets = if ($hasAssets -eq 1) { [int](Get-Scalar -Target $Target -Sql 'select count(*) from public.assets') } else { -1 }
  $prices = if ($hasPrices -eq 1) { [int](Get-Scalar -Target $Target -Sql 'select count(*) from public.price_history_cache') } else { -1 }

  Write-Note "$($Target.Which): tables=$tables policies=$policies ledger_table=$ledgerTbl assets=$assets price_rows=$prices market_data_cache=$mdc"

  $looksProduction = ($ledgerTbl -eq 1 -and $assets -gt 50 -and $prices -gt 1000 -and $mdc -eq 1)

  if ($Expect -eq 'production') {
    if (-not $looksProduction) {
      Fail "$($Target.VarName) claims to be production but its contents do not look like production. Refusing to treat it as the source of truth."
    }
    if ($tables -lt 300 -or $policies -lt 900) {
      Fail "production reports only $tables tables and $policies policies. Expected roughly 305 and 961. Refusing to export a schema this far from the measurement."
    }
    Write-Ok "source IS production ($expectedRef), confirmed by contents as well as by ref"
  }
  else {
    # The hard stop. Everything destructive in this procedure is downstream of
    # this branch, so it is deliberately paranoid.
    if ($looksProduction) {
      Fail "$($Target.VarName) is labelled staging but its contents look like PRODUCTION (ledger present, $assets assets, $prices price rows). REFUSING. Nothing was changed."
    }
    if ($Target.ClaimedRef -eq $PROD_REF) {
      Fail "the restore target names the production ref. REFUSING."
    }
    Write-Ok "target IS staging ($expectedRef), confirmed by contents as well as by ref"
  }

  return [pscustomobject]@{ Tables=$tables; Policies=$policies; LedgerTable=$ledgerTbl; Assets=$assets; Prices=$prices }
}

<#
  Credential and data scan over an artifact. The patterns are shapes, not
  names, because a column called `password` is legitimate while a JWT is not.
#>
function Assert-NoSecrets([string]$Path) {
  $patterns = [ordered]@{
    'a JWT (eyJ...)'                 = 'eyJ[A-Za-z0-9_-]{20,}'
    'a Supabase secret key'          = 'sb_secret_[A-Za-z0-9]'
    'a Supabase publishable key'     = 'sb_publishable_[A-Za-z0-9]'
    'a Supabase access token'        = 'sbp_[0-9a-f]{20,}'
    'an Anthropic key'               = 'sk-ant-'
    'an OpenAI key'                  = 'sk-proj-|sk-[A-Za-z0-9]{32,}'
    'a PEM private key'              = '-----BEGIN [A-Z ]*PRIVATE KEY'
    'a postgres URI with a password' = 'postgres(ql)?://[^:\s]+:[^@\s]+@'
  }
  $hits = @()
  foreach ($name in $patterns.Keys) {
    $m = Select-String -Path $Path -Pattern $patterns[$name] -AllMatches -ErrorAction SilentlyContinue
    if ($m) { $hits += "$name on line(s) $(($m | Select-Object -First 5 | ForEach-Object LineNumber) -join ', ')" }
  }
  if ($hits.Count -gt 0) {
    Fail "$(Split-Path -Leaf $Path) appears to contain a credential: $($hits -join '; '). Nothing was applied. Inspect the file, then delete it."
  }
  Write-Ok "$(Split-Path -Leaf $Path): no credential shape found"
}

function Assert-NoData([string]$Path) {
  $copy   = (Select-String -Path $Path -Pattern '^COPY\s' -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
  $insert = (Select-String -Path $Path -Pattern '^INSERT INTO\s' -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
  if ($copy -ne 0 -or $insert -ne 0) {
    Fail "$(Split-Path -Leaf $Path) contains $copy COPY and $insert INSERT statement(s). This export must carry STRUCTURE ONLY. Nothing was applied."
  }
  Write-Ok "$(Split-Path -Leaf $Path): 0 COPY, 0 INSERT -- structure only"
}

function Assert-DumpComplete([string]$Path) {
  if (-not (Test-Path $Path)) { Fail "$Path was not written." }
  $len = (Get-Item $Path).Length
  if ($len -lt 1024) { Fail "$(Split-Path -Leaf $Path) is only $len bytes. pg_dump did not produce a usable file." }
  # pg_dump writes this trailer only after a successful run, which makes it a
  # better completeness test than a size threshold.
  if (-not (Select-String -Path $Path -Pattern 'PostgreSQL database dump complete' -Quiet)) {
    Fail "$(Split-Path -Leaf $Path) has no completion trailer. The dump was truncated; treat it as unusable."
  }
  $sha = (Get-FileHash -Algorithm SHA256 -Path $Path).Hash
  Write-Ok ("$(Split-Path -Leaf $Path): {0:N0} bytes, complete, sha256 {1}" -f $len, $sha.Substring(0, 16))
  return $sha
}

New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null

# ───────────────────────────────────────────────────────────────────────────
#  Steps
# ───────────────────────────────────────────────────────────────────────────

switch ($Step) {

# ── 1 ─────────────────────────────────────────────────────────────────────
  1 {
    Write-Head 'Step 1 of 7 -- verify identity (read-only, nothing is changed)'
    Write-Note "work directory: $WorkDir"

    $prod    = Get-Target 'prod'
    $staging = Get-Target 'staging'

    # All four parts, including the database name. Comparing only host, port
    # and user called two different databases on one host "the same database"
    # and refused a legitimate pairing -- found by test-restore-guards.mjs.
    if ($prod.PgHost   -eq $staging.PgHost -and
        $prod.Port     -eq $staging.Port   -and
        $prod.User     -eq $staging.User   -and
        $prod.Database -eq $staging.Database) {
      Fail 'both connection strings resolve to the same database. REFUSING.'
    }
    Write-Ok 'the two connection strings are different databases'

    $pInfo = Test-Identity -Target $prod    -Expect 'production'
    $sInfo = Test-Identity -Target $staging -Expect 'staging'

    # Recorded without any credential: refs, host names and counts only.
    @(
      "verified   : $(Get-Date -Format o)"
      "source     : $PROD_REF  host=$($prod.PgHost):$($prod.Port)  tables=$($pInfo.Tables) policies=$($pInfo.Policies) assets=$($pInfo.Assets) price_rows=$($pInfo.Prices)"
      "target     : $STAGING_REF  host=$($staging.PgHost):$($staging.Port)  tables=$($sInfo.Tables) policies=$($sInfo.Policies) assets=$($sInfo.Assets) price_rows=$($sInfo.Prices)"
      'direction  : production -> staging, schema only'
    ) | Set-Content -Path (Marker 1) -Encoding utf8

    Write-Host ''
    Write-Host '  Next: .\Restore-StagingFromProduction.ps1 -Step 2   (back up staging)' -ForegroundColor Yellow
  }

# ── 2 ─────────────────────────────────────────────────────────────────────
  2 {
    Write-Head 'Step 2 of 7 -- back up staging before anything destructive'
    Require-Step 1
    $staging = Get-Target 'staging'
    Test-Identity -Target $staging -Expect 'staging' | Out-Null

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $bSchema = Join-Path $WorkDir "staging-backup-$stamp-public-schema.sql"
    $bData   = Join-Path $WorkDir "staging-backup-$stamp-public-data.sql"
    $bAuth   = Join-Path $WorkDir "staging-backup-$stamp-auth-triggers.sql"

    # Scoped deliberately to `public`, because `public` is the only thing step 5
    # destroys. auth.users, storage.objects and every other schema are left
    # alone -- except for the two auth.users triggers, which depend on public
    # functions and therefore fall with them. Those are captured below, so the
    # backup covers exactly the blast radius and no more.
    Write-Note 'dumping staging public (schema)...'
    Invoke-Pg -Target $staging -Tool pg_dump -OutFile $bSchema `
      -Arguments @('--schema=public', '--schema-only', '--no-publications', '--no-subscriptions')
    $null = Assert-DumpComplete $bSchema

    Write-Note 'dumping staging public (data)...'
    Invoke-Pg -Target $staging -Tool pg_dump -OutFile $bData `
      -Arguments @('--schema=public', '--data-only', '--no-publications', '--no-subscriptions')
    $null = Assert-DumpComplete $bData

    Write-Note 'capturing staging auth.users triggers...'
    Invoke-Pg -Target $staging -Tool psql -OutFile $bAuth `
      -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', @"
select format('drop trigger if exists %I on auth.users;', t.tgname) || chr(10)
       || pg_get_triggerdef(t.oid) || ';'
from pg_trigger t join pg_class c on c.oid=t.tgrelid
     join pg_namespace n on n.oid=c.relnamespace
where not t.tgisinternal and n.nspname='auth' and c.relname='users'
order by t.tgname
"@)
    $trigCount = (Select-String -Path $bAuth -Pattern '^CREATE TRIGGER' -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
    if ($trigCount -lt 1) { Fail "captured $trigCount auth.users trigger(s). Production has 2 and staging had 2; a backup that captured none is not a backup." }
    Write-Ok "captured $trigCount auth.users trigger definition(s)"

    # A backup that cannot be read is not a backup. These files are the only
    # way back if step 5 goes wrong, so they are hashed and the hashes recorded.
    @(
      "taken      : $(Get-Date -Format o)"
      "target     : $STAGING_REF  host=$($staging.PgHost):$($staging.Port)"
      "scope      : schema `public` only -- the only schema step 5 destroys"
      "schema     : $bSchema  sha256=$((Get-FileHash -Algorithm SHA256 $bSchema).Hash)"
      "data       : $bData  sha256=$((Get-FileHash -Algorithm SHA256 $bData).Hash)"
      "auth trig  : $bAuth  ($trigCount trigger(s))"
      ''
      'To restore staging to this state: reset public with'
      '  scripts/staging/reset-staging-public.sql'
      'then apply the schema file, the data file and the trigger file in that order.'
    ) | Set-Content -Path (Marker 2) -Encoding utf8

    Write-Host ''
    Write-Host "  Backup written to $WorkDir" -ForegroundColor Yellow
    Write-Host '  Next: .\Restore-StagingFromProduction.ps1 -Step 3   (export production schema)' -ForegroundColor Yellow
  }

# ── 3 ─────────────────────────────────────────────────────────────────────
  3 {
    Write-Head 'Step 3 of 7 -- export production STRUCTURE ONLY (read-only on production)'
    Require-Step 2
    $prod = Get-Target 'prod'
    Test-Identity -Target $prod -Expect 'production' | Out-Null

    $schemaRaw  = Join-Path $WorkDir 'prod-public-schema.raw.sql'
    $schemaUse  = Join-Path $WorkDir 'prod-public-schema.sql'
    $sidecar    = Join-Path $WorkDir 'prod-sidecar.sql'
    $storage    = Join-Path $WorkDir 'prod-storage.sql'
    $ledger     = Join-Path $WorkDir 'prod-ledger.txt'

    # Privileges and owners are KEPT: the grants are part of the security model
    # being reproduced, and two public functions are owned by the custom role
    # `tesseract_audience_writer`, which the sidecar creates first.
    Write-Note 'pg_dump --schema-only --schema=public ...'
    Invoke-Pg -Target $prod -Tool pg_dump -OutFile $schemaRaw `
      -Arguments @('--schema=public', '--schema-only', '--no-publications', '--no-subscriptions')
    $null = Assert-DumpComplete $schemaRaw

    # pg_dump may or may not emit CREATE/ALTER SCHEMA public depending on who
    # owns it. Step 5 keeps the schema (to preserve its default privileges), so
    # those statements would fail under ON_ERROR_STOP. Stripped visibly rather
    # than hoped away.
    $stripped = 0
    Get-Content -Path $schemaRaw | ForEach-Object {
      if ($_ -match '^\s*CREATE SCHEMA public;' -or $_ -match '^\s*ALTER SCHEMA public OWNER TO') {
        $stripped++
        "-- stripped by Restore-StagingFromProduction.ps1 (step 5 keeps the existing schema): $_"
      } else { $_ }
    } | Set-Content -Path $schemaUse -Encoding utf8
    if ($stripped -gt 0) { Write-Ok "stripped $stripped schema-level statement(s); the public schema on staging is kept, not recreated" }
    else { Write-Ok 'no CREATE/ALTER SCHEMA public statement in the dump' }

    Write-Note 'generating the sidecar (custom role, auth.users triggers)...'
    Invoke-Pg -Target $prod -Tool psql -OutFile $sidecar `
      -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $SqlDir 'export-sidecar.sql'))
    if (-not (Select-String -Path $sidecar -Pattern 'CREATE TRIGGER' -Quiet)) {
      Fail 'the sidecar contains no CREATE TRIGGER. Production has two custom triggers on auth.users; a sidecar without them would silently lose user provisioning.'
    }
    if (-not (Select-String -Path $sidecar -Pattern 'tesseract_audience_writer' -Quiet)) {
      Fail 'the sidecar does not create tesseract_audience_writer. The restore would fail on the first ALTER FUNCTION ... OWNER TO.'
    }
    Write-Ok 'sidecar has the custom role and the auth.users triggers'

    Write-Note 'generating the storage sidecar (buckets, storage.objects policies)...'
    Invoke-Pg -Target $prod -Tool psql -OutFile $storage `
      -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $SqlDir 'export-storage.sql'))
    if (Select-String -Path $storage -Pattern 'ERROR: production has' -Quiet) {
      Fail 'production has a PUBLIC storage bucket. The generator refused. Review it before copying anything to a publicly reachable staging site.'
    }
    $bucketCount = (Select-String -Path $storage -Pattern 'insert into storage\.buckets' -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
    $spCount     = (Select-String -Path $storage -Pattern '^create policy' -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
    Write-Ok "storage sidecar: $bucketCount bucket(s), all written as public=false, and $spCount storage policy(ies)"

    # Version strings only. Needed so that, after step 7, the Supabase CLI does
    # not try to replay 830 migrations against staging.
    Write-Note 'exporting the migration ledger (version strings only)...'
    Invoke-Pg -Target $prod -Tool psql -OutFile $ledger `
      -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c',
                   'copy (select version from supabase_migrations.schema_migrations order by version) to stdout')
    $ledgerRows = (Get-Content -Path $ledger | Where-Object { $_ -match '^\d{14}$' }).Count
    if ($ledgerRows -lt 800) { Fail "the ledger export holds only $ledgerRows versions; production had 830." }
    Write-Ok "$ledgerRows ledger versions exported (14-digit strings, no other content)"

    Write-Head 'the two assertions that make this "schema only" a fact'
    Assert-NoData $schemaUse
    foreach ($f in @($schemaUse, $sidecar, $storage, $ledger)) { Assert-NoSecrets $f }

    @(
      "exported   : $(Get-Date -Format o)"
      "source     : $PROD_REF (read-only)"
      "schema     : $schemaUse  sha256=$((Get-FileHash -Algorithm SHA256 $schemaUse).Hash)"
      "sidecar    : $sidecar"
      "storage    : $storage  ($bucketCount buckets, $spCount policies)"
      "ledger     : $ledger  ($ledgerRows versions)"
      "stripped   : $stripped CREATE/ALTER SCHEMA public statement(s)"
      'asserted   : 0 COPY, 0 INSERT, no credential shape in any artifact'
    ) | Set-Content -Path (Marker 3) -Encoding utf8

    Write-Host ''
    Write-Host '  Next: .\Restore-StagingFromProduction.ps1 -Step 4   (review before anything is applied)' -ForegroundColor Yellow
  }

# ── 4 ─────────────────────────────────────────────────────────────────────
  4 {
    Write-Head 'Step 4 of 7 -- review. Nothing is applied by this step.'
    Require-Step 3
    $prod    = Get-Target 'prod'
    $staging = Get-Target 'staging'

    $schemaUse = Join-Path $WorkDir 'prod-public-schema.sql'
    $storage   = Join-Path $WorkDir 'prod-storage.sql'

    Write-Head 'what the export will create on staging'
    foreach ($pair in @(
      @('CREATE TABLE',                       '^CREATE TABLE '),
      @('CREATE VIEW / MATERIALIZED VIEW',    '^CREATE (OR REPLACE )?(MATERIALIZED )?VIEW '),
      @('CREATE FUNCTION / PROCEDURE',        '^CREATE (OR REPLACE )?(FUNCTION|PROCEDURE) '),
      @('CREATE TYPE / DOMAIN',               '^CREATE (TYPE|DOMAIN) '),
      @('CREATE POLICY',                      '^CREATE POLICY '),
      @('ENABLE ROW LEVEL SECURITY',          'ENABLE ROW LEVEL SECURITY'),
      @('CREATE TRIGGER',                     '^CREATE TRIGGER '),
      @('CREATE INDEX / UNIQUE INDEX',        '^CREATE (UNIQUE )?INDEX '),
      @('GRANT',                              '^GRANT '),
      @('REVOKE',                             '^REVOKE '),
      @('ALTER DEFAULT PRIVILEGES',           '^ALTER DEFAULT PRIVILEGES')
    )) {
      $n = (Select-String -Path $schemaUse -Pattern $pair[1] -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
      Write-Note ('{0,-36} {1,6}' -f $pair[0], $n)
    }

    Write-Head 'inherited default privileges on public (production, read-only)'
    Write-Note 'These decide what FUTURE objects on staging are born with. Step 5'
    Write-Note 'drops objects, not the schema, so these survive unchanged.'
    Invoke-Pg -Target $prod -Tool psql -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', @"
select coalesce(n.nspname,'(all)') as schema, d.defaclobjtype::text as objtype, d.defaclacl::text as acl
from pg_default_acl d left join pg_namespace n on n.oid=d.defaclnamespace
where coalesce(n.nspname,'')='public' order by objtype, acl
"@)
    Write-Note ''
    Write-Note 'READ THAT TABLE. `anon=X` on objtype f means every function created'
    Write-Note 'in public afterwards is born EXECUTE-able by the anon role. That is a'
    Write-Note 'production property (118 SECURITY DEFINER functions are anon-callable'
    Write-Note 'there today), and this procedure reproduces it rather than quietly'
    Write-Note 'diverging -- staging stops predicting production the moment it differs.'
    Write-Note 'Tightening it is a production decision and a separate change.'

    Write-Head 'external integrations reachable from the database itself'
    Invoke-Pg -Target $prod -Tool psql -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', @"
select (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
          where n.nspname='public' and p.prokind='f'
            and pg_get_functiondef(p.oid) ~* 'net\.http_(get|post)') as functions_calling_http,
       (select count(*) from pg_foreign_server) as foreign_servers,
       (select count(*) from cron.job) as cron_jobs_on_production,
       (select count(*) from storage.buckets where public) as public_buckets
"@)
    Write-Note 'functions_calling_http and foreign_servers must read 0: with both at'
    Write-Note 'zero, no restored object can make an outbound call. cron jobs are NOT'
    Write-Note 'copied -- they live in the cron schema, which this procedure never'
    Write-Note 'touches, so staging keeps its current count of 0.'

    Write-Head 'storage objects to be created'
    Get-Content -Path $storage | Where-Object { $_ -match '^insert into storage\.buckets' } |
      ForEach-Object { Write-Note (($_ -replace '^insert into storage\.buckets.*?values \(', '') -replace '\).*$', '') }

    Write-Head 'parity now, before the restore'
    $vp = Join-Path $SqlDir 'verify-parity.sql'
    $pBefore = Get-Scalar -Target $prod    -Sql (Get-Content -Raw $vp)
    $sBefore = Get-Scalar -Target $staging -Sql (Get-Content -Raw $vp)
    Write-Note "production: $pBefore"
    Write-Note "staging   : $sBefore"

    Write-Head 'what is NOT copied'
    foreach ($x in @(
      'table data -- asserted in step 3: 0 COPY, 0 INSERT',
      'auth users, sessions, identities and refresh tokens',
      'storage objects (the files themselves). Buckets only, and all private.',
      'vault secrets, function secrets and environment variables',
      'cron jobs (5 on production, 0 on staging, and it stays 0)',
      'Edge Functions (16 on production, 0 on staging; a separate lane)',
      'the migration ledger ROWS as history -- version strings only, in step 7'
    )) { Write-Note "- $x" }

    if (-not $IAcceptTheReview) {
      Write-Host ''
      Write-Host '  Step 4 has NOT recorded acceptance.' -ForegroundColor Yellow
      Write-Host '  Read the above, then re-run:' -ForegroundColor Yellow
      Write-Host '    .\Restore-StagingFromProduction.ps1 -Step 4 -IAcceptTheReview' -ForegroundColor Yellow
      return
    }

    @(
      "reviewed   : $(Get-Date -Format o)"
      "accepted by: -IAcceptTheReview"
      "prod       : $pBefore"
      "staging    : $sBefore"
    ) | Set-Content -Path (Marker 4) -Encoding utf8
    Write-Ok 'review accepted'
    Write-Host ''
    Write-Host '  Next: .\Restore-StagingFromProduction.ps1 -Step 5   (DESTRUCTIVE -- resets staging public)' -ForegroundColor Red
  }

# ── 5 ─────────────────────────────────────────────────────────────────────
  5 {
    Write-Head 'Step 5 of 7 -- RESET AND RESTORE STAGING. This step is destructive.'
    Require-Step 4
    $staging = Get-Target 'staging'

    # Re-verified here and not taken from step 1, because the environment
    # variable could have changed between steps.
    Write-Note 'confirming the target one more time, from its contents...'
    Test-Identity -Target $staging -Expect 'staging' | Out-Null

    $schemaUse = Join-Path $WorkDir 'prod-public-schema.sql'
    $sidecar   = Join-Path $WorkDir 'prod-sidecar.sql'
    $storage   = Join-Path $WorkDir 'prod-storage.sql'
    foreach ($f in @($schemaUse, $sidecar, $storage)) {
      if (-not (Test-Path $f)) { Fail "$f is missing. Re-run -Step 3." }
    }

    $pgOpts = if ($AllowPopulated) { '-c tq.allow_populated=1' } else { $null }
    if ($AllowPopulated) { Write-Note '-AllowPopulated given: the row-count refusals are relaxed. The ledger refusal is not.' }

    Write-Head '5a. empty public (one transaction; the schema itself is kept)'
    Invoke-Pg -Target $staging -Tool psql -PgOptions $pgOpts `
      -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $SqlDir 'reset-staging-public.sql'))
    Write-Ok 'public is empty; its ACL and default privileges are untouched'

    Write-Head '5b. the custom role and the auth.users triggers'
    # Before the schema, because two functions in the dump are owned by the role.
    Invoke-Pg -Target $staging -Tool psql `
      -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', $sidecar)
    Write-Ok 'role present; auth.users triggers recreated'

    Write-Head '5c. restore production''s public schema (one transaction)'
    # --single-transaction so a failure anywhere leaves staging exactly as 5a
    # left it, rather than half-built.
    Invoke-Pg -Target $staging -Tool psql `
      -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', $schemaUse)
    Write-Ok 'schema restored'

    Write-Head '5d. storage buckets and storage.objects policies (separate transaction)'
    # Separate on purpose: storage.buckets carries Supabase control triggers,
    # and a refusal there must not roll back a correct schema restore.
    $code = Invoke-Pg -Target $staging -Tool psql -AllowFailure `
      -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', $storage)
    if ($code -ne 0) {
      Write-Host '  NOTE storage objects were REFUSED (exit ' -NoNewline -ForegroundColor Yellow
      Write-Host "$code). The schema restore above is unaffected." -ForegroundColor Yellow
      Write-Note 'Create the seven private buckets in Dashboard > Storage, then re-run this'
      Write-Note 'step. Schema parity in step 6 does not depend on them; only storage-backed'
      Write-Note 'flows (attachments, captures, org exports) do.'
    } else {
      Write-Ok 'buckets and storage policies applied'
    }

    @(
      "restored   : $(Get-Date -Format o)"
      "target     : $STAGING_REF"
      "storage    : exit $code"
    ) | Set-Content -Path (Marker 5) -Encoding utf8

    Write-Host ''
    Write-Host '  Next: .\Restore-StagingFromProduction.ps1 -Step 6   (prove parity)' -ForegroundColor Yellow
  }

# ── 6 ─────────────────────────────────────────────────────────────────────
  6 {
    Write-Head 'Step 6 of 7 -- prove parity and re-check security (read-only)'
    Require-Step 5
    $prod    = Get-Target 'prod'
    $staging = Get-Target 'staging'

    $vp   = Get-Content -Raw (Join-Path $SqlDir 'verify-parity.sql')
    $pRow = Get-Scalar -Target $prod    -Sql $vp
    $sRow = Get-Scalar -Target $staging -Sql $vp

    $p = @{}; foreach ($f in ($pRow -split '\|')) { $kv = $f -split '=', 2; if ($kv.Count -eq 2) { $p[$kv[0]] = $kv[1] } }
    $s = @{}; foreach ($f in ($sRow -split '\|')) { $kv = $f -split '=', 2; if ($kv.Count -eq 2) { $s[$kv[0]] = $kv[1] } }

    # ledger_table is expected to differ until step 7 creates it.
    $expectedToDiffer = @('ledger_table')
    $mismatch = @()

    Write-Head 'field-by-field'
    foreach ($k in $p.Keys) {
      $pv = $p[$k]; $sv = if ($s.ContainsKey($k)) { $s[$k] } else { '(absent)' }
      $short = { param($v) if ($v.Length -gt 18) { $v.Substring(0, 16) + '..' } else { $v } }
      if ($pv -eq $sv) {
        Write-Host ('  ok   {0,-18} {1}' -f $k, (& $short $pv)) -ForegroundColor Green
      } elseif ($expectedToDiffer -contains $k) {
        Write-Host ('  --   {0,-18} prod={1} staging={2}  (expected to differ until step 7)' -f $k, $pv, $sv) -ForegroundColor DarkGray
      } else {
        Write-Host ('  FAIL {0,-18} prod={1} staging={2}' -f $k, (& $short $pv), (& $short $sv)) -ForegroundColor Red
        $mismatch += $k
      }
    }

    Write-Head 'security re-check on staging'
    $sec = Get-Scalar -Target $staging -Sql @"
select concat_ws('|',
  'rows_in_public=' || (select coalesce(sum(n_live_tup), 0) from pg_stat_user_tables where schemaname='public'),
  'unconditional=' || (select count(*) from pg_policies where schemaname='public'
                         and (coalesce(qual,'')='true' or coalesce(with_check,'')='true')),
  'rls_off=' || (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
                   where n.nspname='public' and c.relkind='r' and not c.relrowsecurity),
  'public_buckets=' || (select count(*) from storage.buckets where public),
  'net_callers=' || (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                       where n.nspname='public' and p.prokind='f'
                         and pg_get_functiondef(p.oid) ~* 'net\.http_(get|post)'),
  'cron_jobs=' || (select count(*) from cron.job))
"@
    # Separate, because a relation name in a statement is resolved at parse
    # time and this table only exists once the restore has succeeded.
    $aiRows = if ((Get-Scalar -Target $staging -Sql "select case when to_regclass('public.organization_ai_config') is null then 0 else 1 end") -eq '1') {
      [int](Get-Scalar -Target $staging -Sql 'select count(*) from public.organization_ai_config')
    } else { -1 }
    $sec = "$sec|ai_config_rows=$aiRows"
    Write-Note $sec
    foreach ($f in ($sec -split '\|')) {
      $kv = $f -split '=', 2
      if ($kv.Count -ne 2) { continue }
      switch ($kv[0]) {
        'rows_in_public'  { if ([int]$kv[1] -gt 0) { $mismatch += 'rows_in_public (data was copied; it must be 0)' } else { Write-Ok 'staging holds 0 rows in public -- no production data crossed over' } }
        'public_buckets'  { if ([int]$kv[1] -ne 0) { $mismatch += 'public_buckets (a public bucket on a publicly reachable site)' } else { Write-Ok 'no public storage bucket' } }
        'net_callers'     { if ([int]$kv[1] -ne 0) { $mismatch += 'net_callers (the database can make outbound calls)' } else { Write-Ok 'no function can make an outbound HTTP call' } }
        'cron_jobs'       { if ([int]$kv[1] -ne 0) { $mismatch += 'cron_jobs (scheduled work appeared on staging)' } else { Write-Ok 'no cron job on staging' } }
        'rls_off'         { if ([int]$kv[1] -ne 0) { $mismatch += 'rls_off (a public table has RLS disabled)' } else { Write-Ok 'RLS enabled on every table in public' } }
        'ai_config_rows'  { if ([int]$kv[1] -gt 0) { $mismatch += 'ai_config_rows (AI configuration rows exist; BYOK keys must not be copied)' } }
      }
    }

    Write-Host ''
    if ($mismatch.Count -gt 0) {
      Write-Host "  $($mismatch.Count) problem(s): $($mismatch -join ', ')" -ForegroundColor Red
      Write-Host '  Staging is NOT at parity. Do not deploy to it. The backup from step 2 restores it.' -ForegroundColor Red
      exit 1
    }

    @(
      "verified   : $(Get-Date -Format o)"
      "prod       : $pRow"
      "staging    : $sRow"
      "security   : $sec"
    ) | Set-Content -Path (Marker 6) -Encoding utf8
    Write-Host '  PARITY PROVEN. Every field matches except the ledger, which step 7 creates.' -ForegroundColor Green
    Write-Host ''
    Write-Host '  Next: .\Restore-StagingFromProduction.ps1 -Step 7   (the six staging-only migrations)' -ForegroundColor Yellow
  }

# ── 7 ─────────────────────────────────────────────────────────────────────
  7 {
    Write-Head 'Step 7 of 7 -- apply the staging-only migrations the release candidate needs'
    Require-Step 6
    $staging = Get-Target 'staging'
    Test-Identity -Target $staging -Expect 'staging' | Out-Null

    $ledger = Join-Path $WorkDir 'prod-ledger.txt'
    if (-not (Test-Path $ledger)) { Fail "$ledger is missing. Re-run -Step 3." }

    Write-Head '7a. create the migration ledger and seed it with production''s history'
    Write-Note 'Version strings only. Without it the CLI would try to replay 830 migrations.'
    Invoke-Pg -Target $staging -Tool psql `
      -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-c', @"
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (
  version text primary key,
  statements text[],
  name text
);
"@)
    $versions = Get-Content -Path $ledger | Where-Object { $_ -match '^\d{14}$' }
    $values = ($versions | ForEach-Object { "('$_')" }) -join ','
    Invoke-Pg -Target $staging -Tool psql `
      -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-c',
        "insert into supabase_migrations.schema_migrations (version) values $values on conflict (version) do nothing;")
    Write-Ok "$($versions.Count) ledger version(s) seeded"

    Write-Head '7b. apply each migration individually, in version order'
    Write-Note 'One file per transaction. There is no "apply everything pending" mode here,'
    Write-Note 'for the same reason apply-migration.yml does not have one.'
    foreach ($m in $StagingOnlyMigrations) {
      $path = Join-Path $RepoRoot ('supabase\migrations\' + $m)
      if (-not (Test-Path $path)) { Fail "$m is not in supabase/migrations/. Is this worktree on the release candidate?" }
      $version = $m.Substring(0, 14)

      $already = Get-Scalar -Target $staging -Sql "select count(*) from supabase_migrations.schema_migrations where version = '$version'"
      if ([int]$already -gt 0) { Write-Note "skip  $m (already in the ledger)"; continue }

      if ($m -eq '20261212001000_roku_avb_identity_and_events.sql') {
        Write-Note ''
        Write-Note "DATA MIGRATION: $m inserts issuer, security and corporate_action rows."
        Write-Note 'On staging that is a free rehearsal of the production apply. It does NOT'
        Write-Note 'restate any holding and leaves processing_status at pending.'
      }

      Write-Note "apply $m ..."
      Invoke-Pg -Target $staging -Tool psql `
        -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', $path)
      Invoke-Pg -Target $staging -Tool psql `
        -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c',
          "insert into supabase_migrations.schema_migrations (version, name) values ('$version', '$m') on conflict (version) do nothing;")
      Write-Ok "$m applied and recorded"
    }

    Write-Head '7c. confirm each migration''s object actually exists'
    # By object existence, not by the ledger. A ledger row is a claim; an
    # object is the fact. This is the same distinction that cost a day when
    # production's ledger turned out to record none of nine applied migrations.
    $checks = Get-Scalar -Target $staging -Sql @"
select concat_ws('|',
  'calendar_oauth_states=' || (select count(*) from information_schema.tables
     where table_schema='public' and table_name='calendar_oauth_states'),
  'accepted_trades.price_basis=' || (select count(*) from information_schema.columns
     where table_schema='public' and table_name='accepted_trades' and column_name='price_basis'),
  'verified_unapplied_actions_for_assets=' || (select count(*) from pg_proc p
     join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname='verified_unapplied_actions_for_assets'),
  'snapshot_totals_fns=' || (select count(*) from pg_proc p
     join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname in ('recompute_holdings_snapshot_totals','force_holdings_snapshot_totals')),
  'corporate_actions_consideration_cols=' || (select count(*) from information_schema.columns
     where table_schema='public' and table_name='corporate_actions'
       and column_name in ('cash_per_share','successor_security_id')),
  'issuers=' || (select count(*) from public.issuers),
  'securities=' || (select count(*) from public.securities),
  'corporate_actions=' || (select count(*) from public.corporate_actions))
"@
    $bad = @()
    foreach ($f in ($checks -split '\|')) {
      $kv = $f -split '=', 2
      if ($kv.Count -ne 2) { continue }
      $want = switch ($kv[0]) {
        'calendar_oauth_states' { 1 }
        'accepted_trades.price_basis' { 1 }
        'verified_unapplied_actions_for_assets' { 1 }
        'snapshot_totals_fns' { 2 }
        'corporate_actions_consideration_cols' { 2 }
        'issuers' { 3 }
        'securities' { 3 }
        'corporate_actions' { 2 }
        default { $null }
      }
      if ($null -eq $want) { continue }
      if ([int]$kv[1] -ge $want) { Write-Ok ('{0,-38} {1}' -f $kv[0], $kv[1]) }
      else { Write-Host ('  FAIL {0,-38} got {1}, expected at least {2}' -f $kv[0], $kv[1], $want) -ForegroundColor Red; $bad += $kv[0] }
    }
    if ($bad.Count -gt 0) {
      Write-Host "  $($bad.Count) migration object(s) missing: $($bad -join ', ')" -ForegroundColor Red
      exit 1
    }

    @(
      "applied    : $(Get-Date -Format o)"
      "migrations : $($StagingOnlyMigrations -join ', ')"
      "objects    : $checks"
    ) | Set-Content -Path (Marker 7) -Encoding utf8

    Write-Host ''
    Write-Host '  STAGING IS RECONSTRUCTED.' -ForegroundColor Green
    Write-Host '  It now matches production and carries the six migrations the release' -ForegroundColor Green
    Write-Host '  candidate needs. Production was never written to.' -ForegroundColor Green
    Write-Host ''
    Write-Host '  Two things still need you, and neither is a database operation:' -ForegroundColor Yellow
    Write-Host '    1. Dashboard > Authentication > turn OFF "Allow new users to sign up"' -ForegroundColor Yellow
    Write-Host '       for pdajkwtrrjcqnjsyvyqt. The site is publicly reachable.' -ForegroundColor Yellow
    Write-Host '    2. Insert yourself into public.platform_admins on staging, or the' -ForegroundColor Yellow
    Write-Host '       seed-pilot-data function cannot be invoked by anyone.' -ForegroundColor Yellow
  }
}
