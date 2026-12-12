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

  # With -Step 5, do ONLY the object-privilege reconciliation: generate it from
  # production read-only, apply it to staging, verify the result. Nothing is
  # dropped and nothing is restored -- it short-circuits before 5a.
  #
  # It exists because step 6 found, after an otherwise clean restore,
  #   FAIL anon_definer  prod=118 staging=332
  # which is every SECURITY DEFINER function. pg_dump writes each ACL as a
  # delta from the BUILT-IN default, while CREATE applies the DESTINATION's
  # pg_default_acl -- so the anon grants staging's defaults added were never
  # revoked, because on production there is nothing to revoke. See the header
  # of export-acl-reconcile.sql.
  [switch]$ReconcileAcl,

  # Objects dropped per transaction in step 5a. 20 keeps peak lock usage flat
  # and well under the instance's shared lock table, which 286 tables in one
  # transaction exhausted on 2026-12-12. Lower it if `out of shared memory`
  # recurs -- the instance is shared, so a busy moment leaves less headroom.
  [ValidateRange(1, 500)]
  [int]$ResetBatch = 20,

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
$Psql      = Join-Path $PgBin 'psql.exe'
$PgDump    = Join-Path $PgBin 'pg_dump.exe'
$PgRestore = Join-Path $PgBin 'pg_restore.exe'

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
<#
  Warnings pg_dump emits on a healthy database. They are NOT failures and must
  never terminate a run.

  `circular foreign-key constraints` is the one that stopped step 2 on
  2026-12-12. It is pg_dump telling you it could not find a data load order
  that satisfies every foreign key at every moment -- true of this schema, and
  handled by loading data while the constraints do not exist yet (see step 2's
  -Fc archive and the three-section restore). It says nothing about the dump's
  completeness.
#>
$BenignDumpWarnings = @(
  'there are circular foreign-key constraints'
  'consider using a full dump instead of a --data-only'
  'could not resolve dependency loop'
  'warning: database with OID'
)

function Test-BenignStderr([string[]]$Lines) {
  foreach ($l in $Lines) {
    if ([string]::IsNullOrWhiteSpace($l)) { continue }
    $ok = $false
    foreach ($w in $BenignDumpWarnings) { if ($l -like "*$w*") { $ok = $true; break } }
    # pg_dump prefixes continuation lines with "Hint:" / leading whitespace.
    if (-not $ok -and $l -match '^\s' ) { $ok = $true }
    if (-not $ok) { return $false }
  }
  return $true
}

<#
  Runs psql / pg_dump / pg_restore with the connection supplied ENTIRELY
  through the environment, so no host, user, database or password appears in
  argv -- argv is visible to every other process on the machine and lands in
  shell history and crash dumps. Clears the variables in `finally` so a later
  command in the same session cannot inherit a connection by accident.

  ── Three things this function gets right that the first version got wrong ──

  1. **stderr never enters the PowerShell pipeline.** `& exe 2>&1` turns every
     stderr line into an ErrorRecord, and under `$ErrorActionPreference =
     'Stop'` the first one raises a terminating NativeCommandError. That is
     what killed step 2 at line 216 of a 2 MB dump on a pg_dump WARNING, with
     exit code 0. stderr now goes straight to its own file and is classified
     by `Test-BenignStderr` AFTER the exit code is read. The exit code decides
     success; stderr only explains it.

  2. **Payload bytes never pass through PowerShell.** The old code piped
     stdout into `Out-File -Encoding utf8`, which in PowerShell 5.1 prepends a
     UTF-8 BOM, rewrites every newline to CRLF, and -- because stderr had been
     merged in -- interleaved pg_dump's warning text INTO the .sql file. A BOM
     alone makes psql fail on the first statement. Every tool now writes its
     own output with `-f` (pg_dump, pg_restore) or `-o` (psql).

  3. **The exit code is read from the process, not inferred.** `$LASTEXITCODE`
     after a pipeline reflects the last pipeline element, not necessarily the
     native command.
#>
function Invoke-Pg {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)] $Target,
    [Parameter(Mandatory)] [ValidateSet('psql', 'pg_dump', 'pg_restore')] [string]$Tool,
    [Parameter(Mandatory)] [string[]]$Arguments,
    [string]$StderrFile,
    [string]$PgOptions,
    [switch]$AllowFailure,
    [switch]$QuietStderr
  )

  $exe = switch ($Tool) {
    'psql'       { $Psql }
    'pg_dump'    { $PgDump }
    'pg_restore' { $PgRestore }
  }
  if (-not (Test-Path $exe)) { Fail "$exe not found. Pass -PgBin, or set PGBIN." }

  $ownErr = $false
  if (-not $StderrFile) {
    $StderrFile = Join-Path $WorkDir ('.stderr-' + [guid]::NewGuid().ToString('N') + '.txt')
    $ownErr = $true
  }

  $saved = @{}
  foreach ($k in 'PGHOST','PGPORT','PGUSER','PGPASSWORD','PGDATABASE','PGSSLMODE','PGOPTIONS','PGCONNECT_TIMEOUT','PGAPPNAME') {
    $saved[$k] = [Environment]::GetEnvironmentVariable($k)
  }
  $prevEap = $ErrorActionPreference
  $code = $null
  $script:LastPgExit = $null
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

    # Continue, not Stop: a native command writing to stderr must not be a
    # terminating error. The exit code below is what decides.
    $ErrorActionPreference = 'Continue'
    & $exe @Arguments 2> $StderrFile
    $code = $LASTEXITCODE
    $script:LastPgExit = $code
  }
  finally {
    $ErrorActionPreference = $prevEap
    foreach ($k in $saved.Keys) {
      [Environment]::SetEnvironmentVariable($k, $saved[$k])
    }
  }

  $errLines = @()
  if (Test-Path $StderrFile) {
    $errLines = @(Get-Content -Path $StderrFile -ErrorAction SilentlyContinue |
                  Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  }

  if ($code -ne 0) {
    foreach ($l in $errLines) { Write-Host "       $l" -ForegroundColor Red }
    if ($ownErr) { Remove-Item -Force -ErrorAction SilentlyContinue $StderrFile }
    if (-not $AllowFailure) {
      Fail "$Tool exited $code against $($Target.Which). Nothing further was run. stderr is above."
    }
    return
  }

  # Exit 0. Anything on stderr is a warning; say so rather than hiding it,
  # and say so loudly if it is one we do not recognise.
  if ($errLines.Count -gt 0 -and -not $QuietStderr) {
    $benign = Test-BenignStderr $errLines
    foreach ($l in $errLines) {
      Write-Host ("       " + $l) -ForegroundColor $(if ($benign) { 'DarkGray' } else { 'Yellow' })
    }
    if ($benign) {
      Write-Note "(known pg_dump warning, exit code 0 -- not a failure; completeness is verified separately below)"
    } else {
      Write-Host '       NOTE: unrecognised warning on stderr. The tool still exited 0, so this' -ForegroundColor Yellow
      Write-Host '       run continues, but read the line above before trusting the artifact.' -ForegroundColor Yellow
    }
  }
  if ($ownErr) { Remove-Item -Force -ErrorAction SilentlyContinue $StderrFile }
  return
}

<#
  One-line scalar query. -A -t -q -X: unaligned, tuples only, quiet, no psqlrc.
  `-o` so psql writes the file itself; nothing is re-encoded.
#>
function Get-Scalar {
  param([Parameter(Mandatory)] $Target, [Parameter(Mandatory)] [string]$Sql)
  $tmp = Join-Path $WorkDir ('.scalar-' + [guid]::NewGuid().ToString('N') + '.txt')
  try {
    Invoke-Pg -Target $Target -Tool psql -QuietStderr `
      -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-o', $tmp, '-c', $Sql) | Out-Null
    if (-not (Test-Path $tmp)) { return '' }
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

    $stamp   = Get-Date -Format 'yyyyMMdd-HHmmss'
    $bArch   = Join-Path $WorkDir "staging-backup-$stamp-public.dump"
    $bSchema = Join-Path $WorkDir "staging-backup-$stamp-public-schema.sql"
    $bAuth   = Join-Path $WorkDir "staging-backup-$stamp-auth-triggers.sql"
    $bToc    = Join-Path $WorkDir "staging-backup-$stamp-public.toc.txt"

    # Scoped deliberately to `public`, because `public` is the only thing step 5
    # destroys. auth.users, storage.objects and every other schema are left
    # alone -- except for the two auth.users triggers, which depend on public
    # functions and therefore fall with them. Those are captured below, so the
    # backup covers exactly the blast radius and no more.
    #
    # ── Why the restorable artifact is -Fc and not --data-only SQL ──────────
    #
    # This schema has CIRCULAR FOREIGN KEYS. pg_dump says so, and it is true:
    # there is no order in which plain data-only INSERT/COPY statements satisfy
    # every FK at every moment, so a --data-only SQL file can fail on restore
    # through no fault of the dump. The usual answer, --disable-triggers, needs
    # superuser, and the Supabase pooler role is not one.
    #
    # A custom-format archive sidesteps it entirely. pg_restore puts FOREIGN KEY
    # constraints in the POST-DATA section, so restoring
    # pre-data -> data -> post-data loads every row while no FK exists yet, then
    # adds the constraints once. Circular references become a non-issue, and it
    # needs no elevated privilege. The exact commands are written into the
    # marker file below.
    Write-Note 'dumping staging public to a custom-format archive (schema + data)...'
    Invoke-Pg -Target $staging -Tool pg_dump `
      -StderrFile "$bArch.stderr.txt" `
      -Arguments @('--schema=public', '--format=custom', '--no-publications', '--no-subscriptions',
                   '--file', $bArch)

    # A human-readable schema copy as well. Not the restore path -- the archive
    # is -- but a 2 MB text file is what you diff when you want to know what
    # staging looked like, and `git diff` cannot read a -Fc archive.
    Write-Note 'dumping staging public (schema, readable text copy)...'
    Invoke-Pg -Target $staging -Tool pg_dump `
      -StderrFile "$bSchema.stderr.txt" `
      -Arguments @('--schema=public', '--schema-only', '--no-publications', '--no-subscriptions',
                   '--file', $bSchema)
    $null = Assert-DumpComplete $bSchema

    Write-Note 'capturing staging auth.users triggers...'
    Invoke-Pg -Target $staging -Tool psql `
      -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-o', $bAuth, '-c', @"
select format('drop trigger if exists %I on auth.users;', t.tgname) || chr(10)
       || pg_get_triggerdef(t.oid) || ';'
from pg_trigger t join pg_class c on c.oid=t.tgrelid
     join pg_namespace n on n.oid=c.relnamespace
where not t.tgisinternal and n.nspname='auth' and c.relname='users'
order by t.tgname
"@)
    $trigCount = (Select-String -Path $bAuth -Pattern 'CREATE TRIGGER' -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
    if ($trigCount -lt 1) { Fail "captured $trigCount auth.users trigger(s). Production has 2 and staging had 2; a backup that captured none is not a backup." }
    Write-Ok "captured $trigCount auth.users trigger definition(s)"

    # ── Independent completeness verification ──────────────────────────────
    #
    # "pg_dump exited 0" is the tool's own opinion. These checks read the
    # artifact back and compare it against the live database, which is a
    # different claim: that the archive holds an entry for every table, and
    # that every data block in it decompresses.
    Write-Head '2b. verify the backup by reading it back, not by trusting the exit code'

    if (-not (Test-Path $bArch)) { Fail "$bArch was not written." }
    $archLen = (Get-Item $bArch).Length
    if ($archLen -lt 1024) { Fail "the archive is only $archLen bytes. Treat it as unusable." }

    # 1. The table of contents parses. pg_restore --list fails on a truncated
    #    or corrupt archive, so this is a real integrity test of the header
    #    and the TOC.
    Invoke-Pg -Target $staging -Tool pg_restore `
      -Arguments @('--list', '--file', $bToc, $bArch)
    $tocTables = (Select-String -Path $bToc -Pattern '\sTABLE DATA\s' -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
    $tocTotal  = (Get-Content -Path $bToc | Where-Object { $_ -match '^\d+;' } | Measure-Object).Count

    # ── The restore list, with `CREATE SCHEMA public` commented out ─────────
    #
    # The archive's pre-data section contains `CREATE SCHEMA public;`. The
    # reset keeps the schema (it has to -- dropping it destroys default
    # privileges `postgres` cannot recreate), so that statement fails with
    # "schema public already exists", and under --exit-on-error it aborts the
    # whole section. Measured in test-restore-guards.mjs: all three sections
    # returned 1 and NOTHING was restored.
    #
    # pg_restore's own answer is a TOC list with the unwanted entry commented
    # out by a leading semicolon, fed back via --use-list. Done here, at backup
    # time, so the restore command in the marker file is correct as written
    # rather than needing a judgement call at 2am.
    $tocUse = [IO.Path]::ChangeExtension($bToc, 'use.txt')
    $commented = 0
    $tocLines = New-Object System.Collections.Generic.List[string]
    foreach ($line in [System.IO.File]::ReadLines($bToc)) {
      if ($line -match '^\d+;.*\bSCHEMA\b\s+-\s+public\b') {
        $commented++
        $tocLines.Add(';' + $line)
      } else { $tocLines.Add($line) }
    }
    [System.IO.File]::WriteAllLines($tocUse, $tocLines, (New-Object System.Text.UTF8Encoding $false))
    if ($commented -gt 0) {
      Write-Ok "restore list written with $commented 'CREATE SCHEMA public' entry commented out"
    } else {
      Write-Note "no SCHEMA public entry in the TOC; the restore list is a straight copy"
    }

    # 2. Every base table in staging's public has a TABLE DATA entry. pg_dump
    #    emits one per table even when the table is empty, so a shortfall means
    #    a table was skipped -- the failure mode a byte count cannot see.
    $liveTables = [int](Get-Scalar -Target $staging -Sql @"
select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relkind='r'
  and not exists (select 1 from pg_depend d where d.objid=c.oid and d.deptype='e')
"@)
    if ($tocTables -lt $liveTables) {
      Fail "the archive holds TABLE DATA for $tocTables table(s) but staging's public has $liveTables. $($liveTables - $tocTables) table(s) were NOT backed up. Refusing to continue."
    }
    Write-Ok "archive TOC: $tocTotal entries, TABLE DATA for $tocTables of $liveTables live table(s)"

    # 3. Every data block decompresses. --list reads only the TOC; this reads
    #    the whole archive and reconstructs the SQL, which is the only way to
    #    find a corrupt block before you need it.
    $probe = Join-Path $WorkDir ".restore-probe-$stamp.sql"
    try {
      Invoke-Pg -Target $staging -Tool pg_restore `
        -Arguments @('--file', $probe, $bArch)
      if (-not (Test-Path $probe)) { Fail 'pg_restore reconstructed nothing from the archive.' }
      $probeLen = (Get-Item $probe).Length
      if ($probeLen -lt 1024) { Fail "pg_restore reconstructed only $probeLen bytes from the archive." }
      $probeFk = (Select-String -Path $probe -Pattern 'ADD CONSTRAINT .* FOREIGN KEY' -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
      Write-Ok ("every block decompresses: {0:N0} bytes of SQL reconstructed, including {1} FOREIGN KEY constraint(s)" -f $probeLen, $probeFk)
      Write-Note 'Those FKs are in the POST-DATA section, which is why the circular-FK'
      Write-Note 'warning does not affect restorability: data loads before they exist.'
    } finally { Remove-Item -Force -ErrorAction SilentlyContinue $probe }

    $archSha = (Get-FileHash -Algorithm SHA256 $bArch).Hash
    @(
      "taken      : $(Get-Date -Format o)"
      "target     : $STAGING_REF  host=$($staging.PgHost):$($staging.Port)"
      "scope      : schema ``public`` only -- the only schema step 5 destroys"
      "archive    : $bArch"
      "             $archLen bytes  sha256=$archSha"
      "             TOC $tocTotal entries, TABLE DATA for $tocTables of $liveTables table(s)"
      "restore list: $tocUse  ($commented SCHEMA public entry commented out)"
      "schema txt : $bSchema  sha256=$((Get-FileHash -Algorithm SHA256 $bSchema).Hash)"
      "auth trig  : $bAuth  ($trigCount trigger(s))"
      ''
      '── TO RESTORE STAGING TO THIS STATE ──────────────────────────────────'
      ''
      'The archive is custom-format on purpose: this schema has circular foreign'
      'keys, so data must be loaded while no FK exists. pg_restore puts FKs in'
      'the post-data section, so running the three sections in order does that'
      'without needing superuser or --disable-triggers.'
      ''
      '  # 1. empty public (keeps the schema and its default privileges)'
      '  psql -X -q -v ON_ERROR_STOP=1 -f scripts/staging/reset-staging-public.sql'
      ''
      '  # 2. tables, columns, types, functions -- no constraints yet.'
      '  #    --use-list is REQUIRED: it is the copy of the TOC with'
      '  #    `CREATE SCHEMA public` commented out. Without it this section'
      '  #    fails on "schema public already exists" and, under'
      '  #    --exit-on-error, restores nothing at all.'
      "  pg_restore --section=pre-data  --no-owner --exit-on-error --use-list=`"$tocUse`" -d `$env:TQ_STAGING_DB_URL `"$bArch`""
      ''
      '  # 3. the rows, with no foreign key in existence to order them against'
      "  pg_restore --section=data      --no-owner --exit-on-error --use-list=`"$tocUse`" -d `$env:TQ_STAGING_DB_URL `"$bArch`""
      ''
      '  # 4. constraints, indexes, triggers, grants -- FKs validate here, once'
      "  pg_restore --section=post-data --no-owner --exit-on-error --use-list=`"$tocUse`" -d `$env:TQ_STAGING_DB_URL `"$bArch`""
      ''
      '  # 5. the auth.users triggers, which live outside public'
      "  psql -X -q -v ON_ERROR_STOP=1 -f `"$bAuth`""
      ''
      'Do NOT pass --single-transaction to step 3 if the data is large; do pass'
      '--exit-on-error to every one of them, which is what makes a failure stop'
      'rather than leave a half-restored schema that looks fine.'
    ) | Set-Content -Path (Marker 2) -Encoding utf8

    Write-Host ''
    Write-Host "  Backup written to $WorkDir" -ForegroundColor Yellow
    Write-Host "  Restore instructions are in $(Marker 2)" -ForegroundColor Yellow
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
    $role       = Join-Path $WorkDir 'prod-role.sql'
    $roleFin    = Join-Path $WorkDir 'prod-role-finalize.sql'
    $authTrig   = Join-Path $WorkDir 'prod-auth-triggers.sql'
    $stBuckets  = Join-Path $WorkDir 'prod-storage-buckets.sql'
    $stPolicies = Join-Path $WorkDir 'prod-storage-policies.sql'
    $ledger     = Join-Path $WorkDir 'prod-ledger.txt'

    # Privileges and owners are KEPT: the grants are part of the security model
    # being reproduced, and two public functions are owned by the custom role
    # `tesseract_audience_writer`, which the sidecar creates first.
    Write-Note 'pg_dump --schema-only --schema=public ...'
    Invoke-Pg -Target $prod -Tool pg_dump -StderrFile "$schemaRaw.stderr.txt" `
      -Arguments @('--schema=public', '--schema-only', '--no-publications', '--no-subscriptions',
                   '--file', $schemaRaw)
    $null = Assert-DumpComplete $schemaRaw

    # pg_dump may or may not emit CREATE/ALTER SCHEMA public depending on who
    # owns it. Step 5 keeps the schema (to preserve its default privileges), so
    # those statements would fail under ON_ERROR_STOP. Stripped visibly rather
    # than hoped away.
    <#
      Which `ALTER DEFAULT PRIVILEGES FOR ROLE <r>` statements can be executed
      is not a property of the name `postgres`; it is whether the role doing the
      restore can SET ROLE to <r>. Hardcoding `postgres` was right for this pair
      of projects and wrong in general, so the question is asked of staging.

      On the live projects this strips the twelve `FOR ROLE supabase_admin`
      statements (postgres is not a member) and keeps the ten `FOR ROLE
      postgres` ones.
    #>
    $forRoles = New-Object System.Collections.Generic.HashSet[string]
    foreach ($line in [System.IO.File]::ReadLines($schemaRaw)) {
      if ($line -match '^\s*ALTER DEFAULT PRIVILEGES\s+FOR ROLE\s+"?([A-Za-z_][A-Za-z0-9_]*)"?') {
        $null = $forRoles.Add($Matches[1])
      }
    }
    $canActAs = @{}
    if ($forRoles.Count -gt 0) {
      $stagingProbe = Get-Target 'staging'
      $inList = ($forRoles | ForEach-Object { "'" + $_ + "'" }) -join ', '
      $answer = Get-Scalar -Target $stagingProbe -Sql @"
select coalesce(string_agg(r.rolname || '=' || pg_has_role(current_user, r.rolname, 'MEMBER')::text, '|'), '')
from pg_roles r where r.rolname in ($inList)
"@
      foreach ($pair in ($answer -split '\|')) {
        $kv = $pair -split '=', 2
        if ($kv.Count -eq 2) { $canActAs[$kv[0]] = ($kv[1] -eq 'true') }
      }
      Write-Note "default-privilege grantors in the dump: $(($forRoles | Sort-Object) -join ', ')"
      foreach ($r in ($forRoles | Sort-Object)) {
        $ok = if ($canActAs.ContainsKey($r)) { $canActAs[$r] } else { $false }
        Write-Note ("  {0,-22} staging can act as it: {1}" -f $r, $ok)
      }
    }

    $stripped = 0
    $strippedAcl = 0
    $filtered = New-Object System.Collections.Generic.List[string]
    foreach ($line in [System.IO.File]::ReadLines($schemaRaw)) {
      if ($line -match '^\s*CREATE SCHEMA public;' -or $line -match '^\s*ALTER SCHEMA public OWNER TO') {
        $stripped++
        $filtered.Add("-- stripped by Restore-StagingFromProduction.ps1 (step 5 keeps the existing schema): $line")
      }
      # `ALTER DEFAULT PRIVILEGES FOR ROLE <r>` requires membership of <r>.
      # Production's public schema carries SIX default-ACL sets: three granted
      # by `postgres` and three by `supabase_admin`. `postgres` is NOT a member
      # of `supabase_admin` -- verified
      # pg_has_role('postgres','supabase_admin','MEMBER') = false -- so the
      # three supabase_admin statements would fail with "permission denied to
      # change default privileges" and, under ON_ERROR_STOP, abort the restore.
      # They are also unnecessary: staging's platform defaults are already in
      # place and step 5a preserves them (3 entries before, 3 after). Only sets
      # granted BY `postgres` are replayable, and those are kept.
      elseif ($line -match '^\s*ALTER DEFAULT PRIVILEGES\s+FOR ROLE\s+"?([A-Za-z_][A-Za-z0-9_]*)"?' -and
              -not ($canActAs.ContainsKey($Matches[1]) -and $canActAs[$Matches[1]])) {
        $strippedAcl++
        $filtered.Add("-- stripped: the restoring role on staging cannot act as $($Matches[1]), so this cannot be executed: $line")
      }
      else { $filtered.Add($line) }
    }
    # WriteAllLines with an explicit BOM-less UTF8, NOT `Set-Content -Encoding
    # utf8`: PowerShell 5.1's utf8 writes a BOM, and psql fails on the first
    # statement of a BOM-prefixed file. The file this produces is the one step 5
    # feeds to the restore, so the encoding is load-bearing.
    [System.IO.File]::WriteAllLines($schemaUse, $filtered, (New-Object System.Text.UTF8Encoding $false))
    if ($stripped -gt 0) { Write-Ok "stripped $stripped schema-level statement(s); the public schema on staging is kept, not recreated" }
    else { Write-Ok 'no CREATE/ALTER SCHEMA public statement in the dump' }
    if ($strippedAcl -gt 0) { Write-Ok "stripped $strippedAcl ALTER DEFAULT PRIVILEGES statement(s) whose grantor the restoring role cannot act as; staging's own are preserved by 5a" }
    else { Write-Note 'no ALTER DEFAULT PRIVILEGES FOR ROLE <other> in the dump' }

    <#
      FOUR sidecars, not two, and the split is by DEPENDENCY and PRIVILEGE:

        prod-role.sql             before the schema (the schema assigns
                                  function ownership to the role)
        prod-auth-triggers.sql    AFTER the schema (the triggers call
                                  functions that live in public)
        prod-storage-buckets.sql  after, own transaction; postgres HAS insert
        prod-storage-policies.sql last, non-fatal; needs ownership of
                                  storage.objects, which postgres lacks

      The role and the triggers used to share one file, which could not satisfy
      both orderings. On 2026-12-12 that file ran before the schema and failed
      on `function handle_new_user() does not exist`, rolling back the role
      creation with it.
    #>
    Write-Note 'generating the role sidecar (applied BEFORE the schema)...'
    Invoke-Pg -Target $prod -Tool psql `
      -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-o', $role,
                   '-f', (Join-Path $SqlDir 'export-role.sql'))
    if (-not (Select-String -Path $role -Pattern 'tesseract_audience_writer' -Quiet)) {
      Fail 'the role sidecar does not create tesseract_audience_writer. The schema restore would fail on the first ALTER FUNCTION ... OWNER TO.'
    }
    if (Select-String -Path $role -Pattern 'CREATE TRIGGER|create trigger' -Quiet) {
      Fail 'the role sidecar contains a trigger. It runs before the schema, so a trigger there cannot work. Regenerate from export-role.sql.'
    }
    Write-Ok 'role sidecar: creates the role, and nothing that depends on public'
    if (Select-String -Path $role -Pattern 'grant create on schema public' -Quiet) {
      Write-Note 'it includes a TEMPORARY grant of create on schema public to the role:'
      Write-Note 'ALTER ... OWNER TO requires the new owner to hold CREATE on the schema,'
      Write-Note 'and production does not grant it (a superuser assigned the ownership'
      Write-Note 'there). Step 5d revokes it and PROVES it is gone.'
    }

    Write-Note 'generating the role finalize file (reverts the temporary grant)...'
    Invoke-Pg -Target $prod -Tool psql `
      -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-o', $roleFin,
                   '-f', (Join-Path $SqlDir 'export-role-finalize.sql'))
    # The pairing is enforced, not hoped for. If the role sidecar grants CREATE
    # the finalize file MUST revoke it. Both are generated from the same
    # production predicate, so a mismatch means one of them was edited.
    $tmpGrant = [bool](Select-String -Path $role    -Pattern 'grant create on schema public' -Quiet)
    $tmpRevk  = [bool](Select-String -Path $roleFin -Pattern 'revoke create on schema public' -Quiet)
    if ($tmpGrant -ne $tmpRevk) {
      Fail "the role sidecar grants create on schema public ($tmpGrant) but the finalize file revokes it ($tmpRevk). They must agree, or the restore leaves the role holding a privilege production does not give it."
    }
    if (-not (Select-String -Path $roleFin -Pattern 'does not own' -Quiet)) {
      Fail 'the finalize file has no ownership assertion. Without it, step 5d could report success while the two SECURITY DEFINER functions are owned by postgres.'
    }
    Write-Ok "role finalize: revoke emitted=$tmpRevk, with ownership, privilege and attribute assertions"

    Write-Note 'generating the auth.users trigger sidecar (applied AFTER the schema)...'
    Invoke-Pg -Target $prod -Tool psql `
      -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-o', $authTrig,
                   '-f', (Join-Path $SqlDir 'export-auth-triggers.sql'))
    $trigEmitted = (Select-String -Path $authTrig -Pattern 'CREATE TRIGGER' -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
    if ($trigEmitted -lt 1) {
      Fail 'the trigger sidecar contains no CREATE TRIGGER. Production has two custom triggers on auth.users; losing them silently loses user provisioning.'
    }
    if (Select-String -Path $authTrig -Pattern 'drop trigger' -Quiet) {
      Fail 'the trigger sidecar contains DROP TRIGGER. postgres does not own auth.users, so a DROP would fail on any re-run. Regenerate from export-auth-triggers.sql.'
    }
    Write-Ok "auth trigger sidecar: $trigEmitted trigger(s), guarded, no DROP, with a pre-check that their functions exist"

    Write-Note 'generating the storage bucket sidecar...'
    Invoke-Pg -Target $prod -Tool psql `
      -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-o', $stBuckets,
                   '-f', (Join-Path $SqlDir 'export-storage-buckets.sql'))
    if (Select-String -Path $stBuckets -Pattern 'ERROR: production has' -Quiet) {
      Fail 'production has a PUBLIC storage bucket. The generator refused. Review it before copying anything to a publicly reachable staging site.'
    }
    $bucketCount = (Select-String -Path $stBuckets -Pattern 'insert into storage\.buckets' -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
    Write-Ok "storage buckets: $bucketCount, every one written as public=false"

    Write-Note 'generating the storage policy sidecar (expected to be refused)...'
    Invoke-Pg -Target $prod -Tool psql `
      -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-o', $stPolicies,
                   '-f', (Join-Path $SqlDir 'export-storage-policies.sql'))
    $spCount = (Select-String -Path $stPolicies -Pattern 'create policy' -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
    Write-Ok "storage policies: $spCount generated"
    Write-Note 'CREATE POLICY needs ownership of storage.objects, which postgres does not'
    Write-Note 'have. Step 5g applies these non-fatally and reports the refusal.'

    # Version strings only. Needed so that, after step 7, the Supabase CLI does
    # not try to replay 830 migrations against staging.
    Write-Note 'exporting the migration ledger (version strings only)...'
    Invoke-Pg -Target $prod -Tool psql `
      -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-o', $ledger, '-c',
                   'copy (select version from supabase_migrations.schema_migrations order by version) to stdout')
    $ledgerRows = (Get-Content -Path $ledger | Where-Object { $_ -match '^\d{14}$' }).Count
    if ($ledgerRows -lt 800) { Fail "the ledger export holds only $ledgerRows versions; production had 830." }
    Write-Ok "$ledgerRows ledger versions exported (14-digit strings, no other content)"

    Write-Head 'the two assertions that make this "schema only" a fact'
    Assert-NoData $schemaUse
    foreach ($f in @($schemaUse, $role, $roleFin, $authTrig, $stBuckets, $stPolicies, $ledger)) { Assert-NoSecrets $f }

    @(
      "exported   : $(Get-Date -Format o)"
      "source     : $PROD_REF (read-only)"
      "schema     : $schemaUse  sha256=$((Get-FileHash -Algorithm SHA256 $schemaUse).Hash)"
      "role       : $role  (apply BEFORE the schema)"
      "role final : $roleFin  (apply AFTER it; reverts the temporary grant)"
      "auth trig  : $authTrig  ($trigEmitted trigger(s), apply AFTER the schema)"
      "buckets    : $stBuckets  ($bucketCount)"
      "policies   : $stPolicies  ($spCount, expected to be refused)"
      "ledger     : $ledger  ($ledgerRows versions)"
      "stripped   : $stripped CREATE/ALTER SCHEMA public, $strippedAcl ALTER DEFAULT PRIVILEGES FOR ROLE <other>"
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
    $role      = Join-Path $WorkDir 'prod-role.sql'
    $storage   = Join-Path $WorkDir 'prod-storage-buckets.sql'
    foreach ($f in @($schemaUse, $role, $storage)) {
      if (-not (Test-Path $f)) { Fail "$f is missing. Re-run -Step 3; it is read-only on production and keeps the existing backup." }
    }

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

    <#
      ── The OWNER TO preflight ────────────────────────────────────────────

      Step 5c died on 2026-12-12 at

        prod-public-schema.sql:18211: ERROR: permission denied for schema public

      which is `ALTER FUNCTION ... OWNER TO tesseract_audience_writer`.
      PostgreSQL requires the NEW OWNER of an object to hold CREATE on its
      schema. That is not special to one role: EVERY distinct `OWNER TO` target
      in the export has to satisfy it.

      So rather than fix the one role that happened to fail, every owner named
      in the export is enumerated here and checked against staging before
      anything destructive runs. A role that lacks CREATE and is not covered by
      the role sidecar's temporary grant stops step 4, with the statement count
      that would have failed.
    #>
    Write-Head 'every OWNER TO target in the export, and whether it can own there'
    # Only EXECUTABLE statements count. Three things in this file say
    # "OWNER TO" without ever running:
    #
    #   1. the lines step 3 commented out, which is how the first run of this
    #      preflight reported pg_database_owner as a problem when the only
    #      such statement -- ALTER SCHEMA public OWNER TO pg_database_owner --
    #      had already been stripped on line 29
    #   2. dollar-quoted function bodies, of which the export has 431
    #   3. COMMENT ON ... IS '...' text
    #
    # So: skip comment lines, track dollar-quoted bodies, and require the
    # statement to start at column 0, which is where pg_dump puts its own.
    $ownerCounts  = @{}
    $ownerIgnored = 0
    $openTag      = $null
    foreach ($line in [System.IO.File]::ReadLines($schemaUse)) {
      # Dollar-quote tracking first: a body's contents are not statements.
      foreach ($m in [regex]::Matches($line, '\$[A-Za-z_0-9]*\$')) {
        if ($null -eq $openTag) { $openTag = $m.Value }
        elseif ($openTag -eq $m.Value) { $openTag = $null }
      }
      $isComment = $line -match '^\s*--'
      $isBody    = $null -ne $openTag
      if ($line -match '^ALTER\b.*OWNER TO\s+"?([A-Za-z_][A-Za-z0-9_]*)"?\s*;' -and -not $isComment -and -not $isBody) {
        $o = $Matches[1]
        if ($ownerCounts.ContainsKey($o)) { $ownerCounts[$o]++ } else { $ownerCounts[$o] = 1 }
      }
      elseif ($line -match 'OWNER TO\s+"?[A-Za-z_][A-Za-z0-9_]*"?\s*;') { $ownerIgnored++ }
    }
    if ($ownerCounts.Count -eq 0) { Fail 'the export names no executable owner at all. That cannot be right for a dump taken with privileges; check step 3.' }
    if ($ownerIgnored -gt 0) {
      Write-Note "$ownerIgnored further OWNER TO mention(s) are in stripped comments or function bodies and never execute"
    }
    $tempGrantRoles = @()
    foreach ($line in [System.IO.File]::ReadLines($role)) {
      if ($line -match "grant create on schema public to ([A-Za-z_][A-Za-z0-9_]*)") { $tempGrantRoles += $Matches[1] }
    }
    $ownerProblems = @()
    foreach ($o in ($ownerCounts.Keys | Sort-Object)) {
      $exists = (Get-Scalar -Target $staging -Sql "select count(*) from pg_roles where rolname = '$o'") -eq '1'
      $canCreate = if ($exists) { (Get-Scalar -Target $staging -Sql "select has_schema_privilege('$o','public','CREATE')::text") } else { 'n/a' }
      $covered = $tempGrantRoles -contains $o
      $n = $ownerCounts[$o]
      <#
        `pg_database_owner` is a PREDEFINED role, not an ordinary one: it is
        NOLOGIN, it cannot be added to with GRANT, and its membership is
        implicit -- whoever owns the current database is a member. On production
        it holds UC on public because it OWNS public there; on staging public is
        owned by `postgres`, so it holds nothing.

        That means a LIVE `OWNER TO pg_database_owner` could not be fixed by
        granting anything, so it gets its own message instead of the generic
        "add it to export-role.sql" advice. The only such statement production
        emits is `ALTER SCHEMA public OWNER TO pg_database_owner`, which step 3
        strips because step 5 keeps the existing schema -- so in practice this
        branch should never be reached.
      #>
      if ($o -eq 'pg_database_owner') {
        $dbOwner = Get-Scalar -Target $staging -Sql 'select pg_get_userbyid(datdba) from pg_database where datname = current_database()'
        $nspOwner = Get-Scalar -Target $staging -Sql "select pg_get_userbyid(nspowner) from pg_namespace where nspname = 'public'"
        Write-Host ('  FAIL {0,-28} {1,5} executable statement(s)' -f $o, $n) -ForegroundColor Red
        Write-Note "pg_database_owner is a predefined role: membership is implicit (the database owner, $dbOwner) and"
        Write-Note "it cannot be granted CREATE. On staging public is owned by $nspOwner, so it holds nothing there."
        Write-Note 'A live statement assigning ownership to it has to be STRIPPED, not granted around.'
        $ownerProblems += "$o (predefined role, cannot be granted; strip the statement)"
        continue
      }
      if (-not $exists) {
        Write-Host ('  FAIL {0,-28} {1,5} statement(s) -- the role does NOT exist on staging' -f $o, $n) -ForegroundColor Red
        $ownerProblems += "$o (absent)"
      } elseif ($canCreate -eq 'true') {
        Write-Host ('  ok   {0,-28} {1,5} statement(s), has CREATE on public' -f $o, $n) -ForegroundColor Green
      } elseif ($covered) {
        Write-Host ('  --   {0,-28} {1,5} statement(s), no CREATE -- covered by the role sidecar''s temporary grant, reverted in 5d' -f $o, $n) -ForegroundColor Yellow
      } else {
        Write-Host ('  FAIL {0,-28} {1,5} statement(s), no CREATE on public and no temporary grant' -f $o, $n) -ForegroundColor Red
        $ownerProblems += "$o (no CREATE, not covered)"
      }
    }
    if ($ownerProblems.Count -gt 0) {
      Write-Host ''
      Write-Host "  $($ownerProblems.Count) owner(s) cannot receive ownership on staging: $($ownerProblems -join ', ')" -ForegroundColor Red
      Write-Note 'PostgreSQL requires the new owner of an object to hold CREATE on its'
      Write-Note 'schema. Step 5c would abort on the first such statement. Do NOT strip'
      Write-Note 'the OWNER TO lines: two of the functions are SECURITY DEFINER, so their'
      Write-Note 'owner is their privilege boundary, and leaving them owned by postgres is'
      Write-Note 'a privilege escalation. Add the role and its production grants to'
      Write-Note 'scripts/staging/export-role.sql instead, with a matching revoke in'
      Write-Note 'export-role-finalize.sql, then re-run -Step 3.'
      Fail 'the export names an owner staging cannot assign to.'
    }
    Write-Ok "all $($ownerCounts.Count) owner(s) named in the export can receive ownership on staging"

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

    if ($ReconcileAcl) {
      Write-Head 'object-privilege reconciliation only -- nothing is dropped or restored'
      $prodAcl = Get-Target 'prod'
      Test-Identity -Target $prodAcl -Expect 'production' | Out-Null
      $aclFile = Join-Path $WorkDir 'prod-acl-reconcile.sql'

      # Measured before, so the report is a comparison and not an assertion.
      $probe = @"
select concat_ws('|',
  'definers=' || (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                    where n.nspname='public' and p.prokind='f' and p.prosecdef),
  'anon_definer=' || (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                        where n.nspname='public' and p.prokind='f' and p.prosecdef
                          and has_function_privilege('anon', p.oid, 'EXECUTE')),
  'anon_invoker=' || (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                        where n.nspname='public' and p.prokind='f' and not p.prosecdef
                          and has_function_privilege('anon', p.oid, 'EXECUTE')),
  'tables=' || (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
                  where n.nspname='public' and c.relkind='r'),
  'anon_table_select=' || (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
                             where n.nspname='public' and c.relkind='r'
                               and has_table_privilege('anon', c.oid, 'SELECT')),
  'anon_table_write=' || (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
                            where n.nspname='public' and c.relkind='r'
                              and (has_table_privilege('anon', c.oid, 'INSERT')
                                or has_table_privilege('anon', c.oid, 'UPDATE')
                                or has_table_privilege('anon', c.oid, 'DELETE'))),
  'authed_table_select=' || (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
                               where n.nspname='public' and c.relkind='r'
                                 and has_table_privilege('authenticated', c.oid, 'SELECT')),
  'svc_table_select=' || (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
                            where n.nspname='public' and c.relkind='r'
                              and has_table_privilege('service_role', c.oid, 'SELECT')))
"@
      $pBefore = Get-Scalar -Target $prodAcl -Sql $probe
      $sBefore = Get-Scalar -Target $staging -Sql $probe
      Write-Note "production: $pBefore"
      Write-Note "staging   : $sBefore"

      Write-Note 'generating the reconciliation from production (read-only)...'
      Invoke-Pg -Target $prodAcl -Tool psql `
        -Arguments @('-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-o', $aclFile,
                     '-f', (Join-Path $SqlDir 'export-acl-reconcile.sql'))
      Assert-NoData $aclFile
      Assert-NoSecrets $aclFile
      $nRevoke = (Select-String -Path $aclFile -Pattern '^revoke all on ' -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
      $nGrant  = (Select-String -Path $aclFile -Pattern '^grant '         -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
      $nDefRev = (Select-String -Path $aclFile -Pattern '^alter default privileges in schema public revoke' -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
      $nDefGrt = (Select-String -Path $aclFile -Pattern '^alter default privileges in schema public grant'  -AllMatches -ErrorAction SilentlyContinue | Measure-Object).Count
      if ($nRevoke -lt 100 -or $nGrant -lt 100) {
        Fail "the reconciliation has only $nRevoke revoke(s) and $nGrant grant(s). Production has roughly 736 objects; a file this small means the generator produced nothing useful."
      }
      Write-Ok "reconciliation: $nRevoke object revoke(s), $nGrant object grant(s), $nDefRev default-privilege revoke(s), $nDefGrt default-privilege grant(s)"
      Write-Note 'every revoke is followed by production''s own grants for that object, so'
      Write-Note 'this is a replay and not a blanket revoke. Where production is MORE'
      Write-Note 'permissive than staging, it grants.'

      # No --single-transaction: GRANT holds a lock per object to commit, and
      # 736 objects in one transaction is the shape that exhausted this
      # instance's lock table. Every statement is idempotent, so a partial
      # application is a state to re-run from.
      Write-Head 'applying to staging'
      Invoke-Pg -Target $staging -Tool psql `
        -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', $aclFile)

      Write-Head 'after'
      $pAfter = Get-Scalar -Target $prodAcl -Sql $probe
      $sAfter = Get-Scalar -Target $staging -Sql $probe
      $pMap = @{}; foreach ($f in ($pAfter -split '\|')) { $kv = $f -split '=', 2; if ($kv.Count -eq 2) { $pMap[$kv[0]] = $kv[1] } }
      $sMap = @{}; foreach ($f in ($sAfter -split '\|')) { $kv = $f -split '=', 2; if ($kv.Count -eq 2) { $sMap[$kv[0]] = $kv[1] } }
      $aclBad = @()
      foreach ($k in $pMap.Keys | Sort-Object) {
        $pv = $pMap[$k]; $sv = if ($sMap.ContainsKey($k)) { $sMap[$k] } else { '(absent)' }
        if ($pv -eq $sv) { Write-Host ('  ok   {0,-22} {1}' -f $k, $pv) -ForegroundColor Green }
        else {
          Write-Host ('  FAIL {0,-22} prod={1} staging={2}' -f $k, $pv, $sv) -ForegroundColor Red
          $aclBad += $k
        }
      }
      if ($aclBad.Count -gt 0) {
        Fail "$($aclBad.Count) privilege figure(s) still differ: $($aclBad -join ', '). The reconciliation did not converge; re-run this step, and if it repeats the generator needs a look."
      }

      # The default ACLs must still be three entries. Their CONTENTS change;
      # removing an entry would be a different thing and the reset script's
      # assertion depends on the count.
      $defNow = [int](Get-Scalar -Target $staging -Sql "select count(*) from pg_default_acl d join pg_namespace n on n.oid=d.defaclnamespace where n.nspname='public'")
      Write-Ok "default-privilege entries on public: $defNow (contents aligned with production, entries kept)"

      @(
        "reconciled : $(Get-Date -Format o)"
        "target     : $STAGING_REF"
        "file       : $aclFile"
        "statements : $nRevoke revoke, $nGrant grant, $nDefRev default revoke, $nDefGrt default grant"
        "production : $pAfter"
        "staging    : $sAfter"
      ) | Set-Content -Path (Join-Path $WorkDir '05b-acl.ok') -Encoding utf8

      Write-Host ''
      Write-Host '  Object privileges now match production.' -ForegroundColor Green
      Write-Host '  Next: .\Restore-StagingFromProduction.ps1 -Step 6   (prove parity)' -ForegroundColor Yellow
      break
    }

    $schemaUse  = Join-Path $WorkDir 'prod-public-schema.sql'
    $role       = Join-Path $WorkDir 'prod-role.sql'
    $roleFin    = Join-Path $WorkDir 'prod-role-finalize.sql'
    $authTrig   = Join-Path $WorkDir 'prod-auth-triggers.sql'
    $stBuckets  = Join-Path $WorkDir 'prod-storage-buckets.sql'
    $stPolicies = Join-Path $WorkDir 'prod-storage-policies.sql'
    foreach ($f in @($schemaUse, $role, $roleFin, $authTrig, $stBuckets, $stPolicies)) {
      if (-not (Test-Path $f)) {
        Fail "$f is missing. Re-run -Step 3 to regenerate the sidecars; it is read-only on production and keeps the existing backup."
      }
    }

    $pgOptParts = @("-c tq.reset_batch=$ResetBatch")
    if ($AllowPopulated) { $pgOptParts += '-c tq.allow_populated=1' }
    $pgOpts = $pgOptParts -join ' '
    if ($AllowPopulated) { Write-Note '-AllowPopulated given: the row-count refusals are relaxed. The ledger refusal is not.' }
    Write-Note "drop batch size: $ResetBatch object(s) per transaction"

    # Read the lock ceiling before touching anything, so the number that
    # matters is on the record next to the run that depends on it.
    $locks = Get-Scalar -Target $staging -Sql @"
select concat_ws(' ',
  'max_locks_per_transaction=' || current_setting('max_locks_per_transaction'),
  'max_connections=' || current_setting('max_connections'),
  'approx_slots=' || (current_setting('max_locks_per_transaction')::int
                      * (current_setting('max_connections')::int
                         + current_setting('max_prepared_transactions')::int)),
  'held_now=' || (select count(*) from pg_locks))
"@
    Write-Note $locks

    Write-Head '5a. empty public, in batches (the schema itself is kept)'
    # NOT --single-transaction. The reset commits every 20 objects on purpose:
    # 286 DROP TABLE ... CASCADE in one transaction exhausted the instance's
    # shared lock table on 2026-12-12 and died on the 205th table. See the
    # header of reset-staging-public.sql.
    Invoke-Pg -Target $staging -Tool psql -PgOptions $pgOpts `
      -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', (Join-Path $SqlDir 'reset-staging-public.sql'))
    Write-Ok 'public is empty; its ACL and default privileges are untouched'

    Write-Head '5b. the custom role (BEFORE the schema)'
    # The role ONLY. It has to exist before the schema, because the dump
    # assigns ownership of two public functions to it. The auth.users triggers
    # used to be in this same file, and that was wrong in the other direction:
    # they call functions that live in public, so they cannot exist until after
    # the schema restore. See 5d.
    Invoke-Pg -Target $staging -Tool psql `
      -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', $role)
    Write-Ok 'tesseract_audience_writer present, and postgres is a member of it'

    <#
      5c. The schema restore. NOT --single-transaction either, for the same
      reason as 5a and more acutely: this file creates roughly 305 tables,
      1,316 indexes, 961 policies and 431 functions, and CREATE takes locks
      that are held until commit just as DROP does. Wrapping it would ask the
      instance for more lock slots than the reset did, against the same
      ceiling that has already proven too low.

      What is given up is atomicity: a failure part-way leaves a half-built
      schema. What replaces it is RE-RUNNABILITY. Re-running -Step 5 empties
      public again (the reset is idempotent and resumable) and restores from
      the same verified export, so a half-built schema is a state to repeat
      the command from, not damage. Step 6 is what establishes the result --
      a fingerprint over every column and every policy -- and a transaction
      boundary never established that.
    #>
    Write-Head '5c. restore production''s public schema'
    Write-Note 'not wrapped in one transaction: see 5a. A failure here is recoverable'
    Write-Note 'by re-running -Step 5, and step 6 is what proves the end state.'
    Invoke-Pg -Target $staging -Tool psql `
      -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', $schemaUse)
    Write-Ok 'schema restored'

    Write-Head '5d. revert the role''s temporary grant, and PROVE production parity'
    # export-role.sql granted `tesseract_audience_writer` CREATE on schema
    # public, because PostgreSQL requires the new owner of an object to hold
    # CREATE on its schema and 5c transfers two functions to it. Production does
    # NOT grant that: there a superuser assigned the ownership and bypassed the
    # check.
    #
    # This revokes it and asserts the end state against values read from
    # production at generation time -- CREATE false, USAGE true, the role owning
    # exactly the routines production gives it, attributes unchanged. Those two
    # functions are SECURITY DEFINER, so if the ownership did not take they run
    # with postgres authority instead of the confined role's. That is why it is
    # asserted by name and not counted.
    Invoke-Pg -Target $staging -Tool psql `
      -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', $roleFin)
    $roleCreate = Get-Scalar -Target $staging -Sql "select has_schema_privilege('tesseract_audience_writer','public','CREATE')::text"
    $roleUsage  = Get-Scalar -Target $staging -Sql "select has_schema_privilege('tesseract_audience_writer','public','USAGE')::text"
    $roleOwns   = [int](Get-Scalar -Target $staging -Sql "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.proowner='tesseract_audience_writer'::regrole")
    if ($roleCreate -ne 'false') {
      Fail 'tesseract_audience_writer still holds CREATE on schema public. Production does not grant it. The temporary grant was not reverted.'
    }
    Write-Ok "role left as production has it: create=$roleCreate usage=$roleUsage, owning $roleOwns routine(s)"

    Write-Head '5e. the auth.users triggers (AFTER the schema, because they need it)'
    # These execute public.handle_new_user() and public.deactivate_user_coverage().
    # 5a dropped those functions and CASCADE took the triggers with them --
    # confirmed on staging: 2 custom triggers before, 0 after. The file itself
    # checks the functions are present before attempting a trigger, so a wrong
    # order fails with a message naming the cause rather than
    # "function does not exist".
    #
    # No DROP TRIGGER in that file: postgres has the TRIGGER privilege on
    # auth.users but does NOT own it, so a DROP would be refused on any
    # re-run. Each trigger is created only if absent.
    Invoke-Pg -Target $staging -Tool psql `
      -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', $authTrig)
    $trigNow = [int](Get-Scalar -Target $staging -Sql @"
select count(*) from pg_trigger t
  join pg_class c on c.oid = t.tgrelid
  join pg_namespace n on n.oid = c.relnamespace
where not t.tgisinternal and n.nspname = 'auth' and c.relname = 'users'
"@)
    if ($trigNow -lt 2) {
      Fail "auth.users carries $trigNow custom trigger(s); production has 2. User provisioning would be silently broken on staging."
    }
    Write-Ok "auth.users carries $trigNow custom trigger(s), matching production"

    Write-Head '5f. storage buckets (own transaction)'
    # storage.buckets carries Supabase control triggers, and a refusal there
    # must not roll back a correct schema restore. postgres HAS insert on it.
    Invoke-Pg -Target $staging -Tool psql -AllowFailure `
      -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', $stBuckets)
    $bucketExit = $script:LastPgExit
    $bucketNow = [int](Get-Scalar -Target $staging -Sql 'select count(*) from storage.buckets')
    $publicNow = [int](Get-Scalar -Target $staging -Sql 'select count(*) from storage.buckets where public')
    if ($bucketExit -eq 0) { Write-Ok "$bucketNow bucket(s) on staging, $publicNow of them public" }
    else {
      Write-Host "  NOTE storage buckets were refused (exit $bucketExit). $bucketNow bucket(s) present." -ForegroundColor Yellow
      Write-Note 'Create them in Dashboard > Storage. Schema parity in step 6 does not'
      Write-Note 'depend on them; only storage-backed flows do.'
    }
    if ($publicNow -ne 0) {
      Fail "$publicNow PUBLIC bucket(s) on staging. The site is publicly reachable; a public bucket there is a public bucket."
    }

    Write-Head '5g. storage.objects policies (expected to be refused, non-fatal)'
    # CREATE POLICY requires OWNERSHIP of the table. storage.objects is owned
    # by supabase_storage_admin and postgres is not a member of it -- verified
    # pg_has_role('postgres','supabase_storage_admin','MEMBER') = false. So
    # this is attempted, reported, and not treated as a failure of the restore.
    Invoke-Pg -Target $staging -Tool psql -AllowFailure `
      -Arguments @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', $stPolicies)
    $polExit = $script:LastPgExit
    $polNow = [int](Get-Scalar -Target $staging -Sql "select count(*) from pg_policies where schemaname='storage'")
    if ($polExit -eq 0 -and $polNow -gt 0) {
      Write-Ok "$polNow storage policy(ies) applied"
    } else {
      Write-Host "  EXPECTED: storage policies refused (exit $polExit); $polNow present." -ForegroundColor Yellow
      Write-Note 'postgres does not own storage.objects, so it cannot create policies on it.'
      Write-Note "The generated file is $stPolicies -- it can be applied from the"
      Write-Note 'Dashboard SQL editor, which runs with more authority than the pooler role.'
      Write-Note 'Nothing else in this procedure depends on it.'
    }

    @(
      "restored   : $(Get-Date -Format o)"
      "target     : $STAGING_REF"
      "role       : create=$roleCreate usage=$roleUsage owns=$roleOwns"
      "auth trig  : $trigNow on auth.users"
      "buckets    : exit $bucketExit, $bucketNow present, $publicNow public"
      "policies   : exit $polExit, $polNow present (refusal here is expected)"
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

    # Two fields CANNOT be reproduced through this connection, and a lower
    # value on staging is tighter than production rather than drifted. They are
    # reported, and they fail only if staging comes out HIGHER -- which would be
    # a widening, not a shortfall.
    #
    #   storage_policies  CREATE POLICY needs ownership of storage.objects,
    #                     owned by supabase_storage_admin; postgres is not a
    #                     member. Production has 23, staging will have 0.
    #
    #   defacl_anon_fn    production's public schema carries TWO default-ACL
    #                     sets granting anon EXECUTE on future functions, one
    #                     from postgres and one from supabase_admin. Only the
    #                     postgres one is replayable, so staging ends at 1.
    #                     Fewer anon grants is not a parity failure.
    $tighterIsFine = @('storage_policies', 'defacl_anon_fn')
    $mismatch = @()
    $tighter = @()

    Write-Head 'field-by-field'
    foreach ($k in $p.Keys) {
      $pv = $p[$k]; $sv = if ($s.ContainsKey($k)) { $s[$k] } else { '(absent)' }
      $short = { param($v) if ($v.Length -gt 18) { $v.Substring(0, 16) + '..' } else { $v } }
      if ($pv -eq $sv) {
        Write-Host ('  ok   {0,-18} {1}' -f $k, (& $short $pv)) -ForegroundColor Green
      } elseif ($expectedToDiffer -contains $k) {
        Write-Host ('  --   {0,-18} prod={1} staging={2}  (expected to differ until step 7)' -f $k, $pv, $sv) -ForegroundColor DarkGray
      } elseif ($tighterIsFine -contains $k -and ($pv -as [int]) -ne $null -and ($sv -as [int]) -ne $null -and [int]$sv -le [int]$pv) {
        Write-Host ('  --   {0,-18} prod={1} staging={2}  (tighter than production, not reproducible here)' -f $k, $pv, $sv) -ForegroundColor Yellow
        $tighter += "$k (prod=$pv, staging=$sv)"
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
    if ($tighter.Count -gt 0) {
      Write-Host "  $($tighter.Count) field(s) are TIGHTER than production, which is not a failure:" -ForegroundColor Yellow
      foreach ($t in $tighter) { Write-Note $t }
      Write-Note 'Both need an authority the pooler role does not have. The generated'
      Write-Note 'storage policy file can be applied from the Dashboard SQL editor if'
      Write-Note 'storage-backed flows (attachments, captures, org exports) are needed.'
      Write-Host ''
    }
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
    if ($tighter.Count -gt 0) {
      Write-Host "  PARITY PROVEN. Every field matches except the ledger (step 7 creates it) and" -ForegroundColor Green
      Write-Host "  $($tighter.Count) field(s) staging holds TIGHTER than production, listed above." -ForegroundColor Green
    } else {
      Write-Host '  PARITY PROVEN. Every field matches except the ledger, which step 7 creates.' -ForegroundColor Green
    }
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
