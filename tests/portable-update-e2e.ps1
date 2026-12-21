# Verify the actual helper against fake executables, never an installed app.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'This fixture is for an isolated Windows CI runner.' }
$helper = (Resolve-Path -LiteralPath 'target/release/updater.exe').Path
$fixture = (Resolve-Path -LiteralPath 'tests/fixtures/portable-update-process.rs').Path
$base = [IO.Path]::GetTempPath()
$root = Join-Path $base ("mymoment-update-fixture-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
function Start-Fixture([string]$binary, [string[]]$paramsList, [bool]$failBoot = $false) {
  $info = [Diagnostics.ProcessStartInfo]::new($binary)
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  foreach ($p in $paramsList) { $info.ArgumentList.Add($p) }
  if ($failBoot) { $info.Environment['MOMENT_FIXTURE_EXIT_EARLY'] = '1' }
  [Diagnostics.Process]::Start($info)
}
function Wait-File([string]$path) {
  $deadline = (Get-Date).AddSeconds(8)
  while (!(Test-Path -LiteralPath $path) -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 100
  }
  if (!(Test-Path -LiteralPath $path)) { throw "Fixture marker missing: $path" }
}
try {
  foreach ($rollback in @($false, $true)) {
    $case = Join-Path $root "rollback-$rollback"
    $install = Join-Path $case 'install'
    $bundle = Join-Path $case 'MyMoment-9.8.7-win64'
    $job = Join-Path $base ("mymoment-update-" + [Guid]::NewGuid().ToString('N').Substring(0, 16))
    New-Item -ItemType Directory -Path $install, $bundle, $job -Force | Out-Null
    $app = Join-Path $install 'MyMoment.exe'
    $new = Join-Path $bundle 'MyMoment.exe'
    $linkedFixture = Join-Path $case 'new-app-fixture.exe'
    $oldProcess = $null
    $worker = $null
    try {
      $env:MOMENT_FIXTURE_ROLE = 'old'
      rustc $fixture -o $app
      if ($LASTEXITCODE -ne 0) { throw 'Cannot build the old app fixture.' }
      $env:MOMENT_FIXTURE_ROLE = 'new'
      # Link outside the bundle: MSVC may emit a PDB alongside the executable.
      # Production likewise packages just its explicitly chosen files.
      rustc $fixture -o $linkedFixture
      if ($LASTEXITCODE -ne 0) { throw 'Cannot build the new app fixture.' }
      Copy-Item -LiteralPath $linkedFixture -Destination $new
      [IO.File]::WriteAllText((Join-Path $install 'moment-scan.exe'), 'old scanner')
      [IO.File]::WriteAllText((Join-Path $bundle 'moment-scan.exe'), 'MZ new scanner')
      [IO.File]::WriteAllText((Join-Path $install 'MyMoment-appearance.json'), 'keep my settings')
      [IO.File]::WriteAllText((Join-Path $install 'library.db'), 'keep my data')
      Copy-Item -LiteralPath $helper -Destination $install
      Copy-Item -LiteralPath $helper -Destination $bundle
      Copy-Item -LiteralPath $helper -Destination $job
      $zip = Join-Path $job 'release.zip'
      Compress-Archive -LiteralPath $bundle -DestinationPath $zip
      $archive = [IO.Compression.ZipFile]::OpenRead($zip)
      try { Write-Host ('Fixture ZIP: ' + ($archive.Entries.FullName -join ', ')) }
      finally { $archive.Dispose() }
      $digest = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
      $oldHash = (Get-FileHash -LiteralPath $app -Algorithm SHA256).Hash
      $newHash = (Get-FileHash -LiteralPath $new -Algorithm SHA256).Hash
      $oldProcess = Start-Fixture $app @()
      Wait-File (Join-Path $install 'old-running')
      $worker = Start-Fixture (Join-Path $job 'updater.exe') @([string]$oldProcess.Id, $app, '9.8.7', $digest) $rollback
      $line = $worker.StandardOutput.ReadLineAsync().WaitAsync([TimeSpan]::FromSeconds(30)).GetAwaiter().GetResult()
      if ($line -ne 'mymoment-update-ready-v1') { throw "Updater did not prepare: $line" }
      if ($oldProcess.HasExited -or (Get-FileHash -LiteralPath $app).Hash -ne $oldHash) {
        throw 'The helper changed the executable before the original process exited.'
      }
      [IO.File]::WriteAllText((Join-Path $install 'old-exit'), '')
      if (!$worker.WaitForExit(20000) -or $worker.ExitCode -ne 0) { throw 'Updater did not finish.' }
      if ($rollback) {
        Wait-File (Join-Path $install 'old-restarted')
        if ((Get-FileHash -LiteralPath $app).Hash -ne $oldHash) { throw 'The original program was not restored.' }
      } else {
        Wait-File (Join-Path $install 'new-started')
        if ((Get-FileHash -LiteralPath $app).Hash -ne $newHash) { throw 'The updated program was not started.' }
        Start-Sleep -Seconds 2
      }
      if ((Get-Content -LiteralPath (Join-Path $install 'library.db') -Raw) -ne 'keep my data' -or
          (Get-Content -LiteralPath (Join-Path $install 'MyMoment-appearance.json') -Raw) -ne 'keep my settings') {
        throw 'Update or rollback changed user data.'
      }
      Write-Host "Portable updater fixture passed: rollback=$rollback"
    } finally {
      foreach ($proc in @($oldProcess,$worker)) {
        if ($null -ne $proc -and !$proc.HasExited) { $proc.Kill(); $proc.WaitForExit() }
      }
      foreach ($name in @('release.zip','updater.exe','started','finished')) {
        Remove-Item -LiteralPath (Join-Path $job $name) -Force -ErrorAction SilentlyContinue
      }
      Remove-Item -LiteralPath $job -ErrorAction SilentlyContinue
    }
  }
} finally {
  $temp = (Resolve-Path -LiteralPath $base).Path.TrimEnd([char]'\') + '\'
  $resolved = (Resolve-Path -LiteralPath $root).Path
  if (!$resolved.StartsWith($temp, [StringComparison]::OrdinalIgnoreCase) -or
      (Split-Path -Path $resolved -Leaf) -notlike 'mymoment-update-fixture-*') {
    throw 'Refusing to remove a directory outside the test temp root.'
  }
  Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction SilentlyContinue
}
