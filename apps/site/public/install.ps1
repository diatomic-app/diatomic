# Diatomic installer for Windows. No Node.js needed: it brings its own.
#
#   powershell -ExecutionPolicy ByPass -c "irm https://diatomic.app/install.ps1 | iex"
#
# What it does, all inside %LOCALAPPDATA%\diatomic (or $env:DIATOMIC_HOME), with no admin rights:
#   1. Downloads the current Node.js LTS from nodejs.org and checks its SHA-256 against the
#      release's SHASUMS256.txt, unless Node.js 22 or newer is already installed.
#   2. Installs @diatomic-app/cli from npm (npm checks the package's integrity).
#   3. Adds a `diatomic` command and puts its folder on your user PATH.
#
# Options, as environment variables: DIATOMIC_HOME, DIATOMIC_VERSION (default latest),
# DIATOMIC_NODE_VERSION (default: current LTS), DIATOMIC_OWN_NODE=1 (always download Node.js).
#
# To uninstall: delete %LOCALAPPDATA%\diatomic and remove its bin folder from your user PATH.

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function Install-Diatomic {
  $HomeDir = if ($env:DIATOMIC_HOME) { $env:DIATOMIC_HOME } else { Join-Path $env:LOCALAPPDATA "diatomic" }
  $CliVersion = if ($env:DIATOMIC_VERSION) { $env:DIATOMIC_VERSION } else { "latest" }
  $NodeDist = "https://nodejs.org/dist"
  $Bin = Join-Path $HomeDir "bin"
  $Tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("diatomic-" + [guid]::NewGuid())
  New-Item -ItemType Directory -Force -Path $Bin, $Tmp | Out-Null

  try {
    $node = Get-Command node -ErrorAction SilentlyContinue
    $useOwn = $env:DIATOMIC_OWN_NODE -eq "1" -or -not $node
    if (-not $useOwn) {
      $major = [int](& node -p "process.versions.node.split('.')[0]")
      if ($major -lt 22) { $useOwn = $true }
    }

    if ($useOwn) {
      $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
      $version = $env:DIATOMIC_NODE_VERSION
      if (-not $version) {
        # The newest LTS release. Releases come newest first; PowerShell 7 doesn't unroll the
        # JSON array in a pipeline, so walk it.
        foreach ($release in (Invoke-RestMethod "$NodeDist/index.json")) {
          if ($release.lts) { $version = $release.version; break }
        }
        if (-not $version) { throw "Couldn't find a Node.js LTS release" }
      }
      if (-not $version.StartsWith("v")) { $version = "v$version" }
      $name = "node-$version-win-$arch"
      Write-Host "Downloading Node.js $version (win-$arch)..."
      $zip = Join-Path $Tmp "$name.zip"
      Invoke-WebRequest "$NodeDist/$version/$name.zip" -OutFile $zip -UseBasicParsing
      $sums = (Invoke-WebRequest "$NodeDist/$version/SHASUMS256.txt" -UseBasicParsing).Content
      $line = ($sums -split "`n") | Where-Object { $_ -match " $([regex]::Escape("$name.zip"))$" } | Select-Object -First 1
      if (-not $line) { throw "No checksum for $name.zip in SHASUMS256.txt" }
      $want = ($line -split "\s+")[0].ToLower()
      $got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
      if ($want -ne $got) { throw "Node.js download doesn't match its checksum (wanted $want, got $got)" }
      Expand-Archive $zip -DestinationPath $Tmp -Force
      $nodeDir = Join-Path $HomeDir "node"
      if (Test-Path $nodeDir) { Remove-Item $nodeDir -Recurse -Force }
      Move-Item (Join-Path $Tmp $name) $nodeDir
      $nodeExe = Join-Path $nodeDir "node.exe"
      $npm = Join-Path $nodeDir "npm.cmd"
      $env:PATH = "$nodeDir;$env:PATH"
    } else {
      $nodeExe = $node.Source
      $npm = (Get-Command npm).Source
      Write-Host "Using your Node.js $(& node --version)."
    }

    Write-Host "Installing @diatomic-app/cli@$CliVersion..."
    $prefix = Join-Path $HomeDir "cli"
    & $npm install --global --prefix $prefix --no-fund --no-audit --loglevel=error "@diatomic-app/cli@$CliVersion"
    if ($LASTEXITCODE -ne 0) { throw "npm install failed" }

    # On Windows, npm --global --prefix puts packages in <prefix>\node_modules.
    $main = Join-Path $prefix "node_modules\@diatomic-app\cli\dist\main.js"
    $launcher = Join-Path $Bin "diatomic.cmd"
    Set-Content -Path $launcher -Encoding ASCII -Value @(
      "@echo off",
      "set DIATOMIC_LAUNCHER=$launcher",
      "`"$nodeExe`" `"$main`" %*"
    )
    $installed = & $launcher --version
    if (-not $installed) { throw "Installed, but 'diatomic --version' didn't run" }

    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if (-not (($userPath -split ";") -contains $Bin)) {
      [Environment]::SetEnvironmentVariable("Path", "$Bin;$userPath", "User")
      Write-Host "Added $Bin to your user PATH."
    }
    Write-Host ""
    Write-Host "Diatomic $installed is installed in $HomeDir."
    Write-Host "Open a new terminal and run 'diatomic' in a project folder to start."
  } finally {
    Remove-Item $Tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

Install-Diatomic
